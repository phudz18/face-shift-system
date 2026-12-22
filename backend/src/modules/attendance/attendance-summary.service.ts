import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import {
  AttendanceEventType,
  AttendanceMethod,
  AttendanceSummaryStatus,
  AuditAction,
  BranchRole,
  Prisma,
  type AttendanceAdjustment,
  type AttendanceEvent,
  type AttendancePeriodLock,
  type Branch,
  type DailyAttendanceSummary,
  type Shift,
  type ShiftTemplate,
} from '@prisma/client';
import type { Job } from 'bullmq';
import dayjs from 'dayjs';
import timezone from 'dayjs/plugin/timezone.js';
import utc from 'dayjs/plugin/utc.js';
import {
  BusinessException,
  ErrorCode,
} from '../../common/constants/error-codes.constant.js';
import { DEFAULT_TIMEZONE } from '../../common/constants/system.constant.js';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator.js';
import type { PaginatedResult } from '../../common/dto/api-response.dto.js';
import { PaginationMetaDto } from '../../common/dto/pagination-meta.dto.js';
import {
  calculateEarlyLeaveMinutes,
  calculateLateMinutes,
  nowUtc,
  toBranchTime,
} from '../../common/utils/date-time.util.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import {
  JOB_NAMES,
  QUEUE_NAMES,
} from '../../core/queue/queue.constant.js';
import { EmployeeService } from '../employee/employee.service.js';
import { AuditService } from '../audit/audit.service.js';
import { AUDIT_TABLES } from '../audit/dto/filter-audit-log.dto.js';
import { NOTIFICATION_TYPES } from '../notification/dto/filter-notification.dto.js';
import { NotificationService } from '../notification/notification.service.js';
import { ShiftService } from '../shift/shift.service.js';
import { TenantService } from '../tenant/tenant.service.js';
import type {
  AdjustAttendanceDto,
  FilterDailySummaryDto,
} from './dto/adjust-attendance.dto.js';
import type {
  FilterPeriodLockDto,
  LockPeriodDto,
} from './dto/lock-period.dto.js';

dayjs.extend(utc);
dayjs.extend(timezone);

const MAX_SUMMARY_QUERY_DAYS = 62;
const PAYROLL_LOCK_TAG = '[PAYROLL_LOCKED]';

export interface RecalculateDailySummaryJobData {
  tenantId: string;
  branchId: string;
  employeeId: string;
  dateYmd: string;
  shiftId: string | null;
}

export interface SummarySnapshot {
  firstCheckIn: string | null;
  lastCheckOut: string | null;
  actualWorkHours: number;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  overtimeHours: number;
  status: AttendanceSummaryStatus;
}

export interface DailyAttendanceSummaryView {
  id: string;
  tenantId: string;
  branchId: string;
  employeeId: string;
  shiftId: string | null;
  date: string;
  firstCheckIn: Date | null;
  lastCheckOut: Date | null;
  actualWorkHours: number;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  overtimeHours: number;
  status: AttendanceSummaryStatus;
  rebuiltAt: Date;
  employee?: {
    id: string;
    employeeCode: string;
    fullName: string;
    departmentId: string | null;
  };
  shift?: {
    id: string;
    startTime: Date;
    endTime: Date;
    status: string;
    shiftTemplate: {
      id: string;
      code: string;
      name: string;
      isOvernight: boolean;
    } | null;
  } | null;
}

export interface DailyAttendanceSummaryDetailView
  extends DailyAttendanceSummaryView {
  events: AttendanceEvent[];
  adjustments: AttendanceAdjustment[];
}

export interface PayrollEmployeePeriodSummary {
  employeeId: string;
  employeeCode: string;
  fullName: string;
  homeBranchId: string;
  totalWorkHours: number;
  totalOvertimeHours: number;
  totalLateMinutes: number;
  totalEarlyLeaveMinutes: number;
  presentDays: number;
  lateDays: number;
  absentDays: number;
  leaveDays: number;
  holidayDays: number;
  summaries: DailyAttendanceSummaryView[];
}

export type PeriodUnlockGuard = (
  tenantId: string,
  branchId: string,
  period: string,
) => Promise<boolean>;

interface ComputedMetrics {
  firstCheckIn: Date | null;
  lastCheckOut: Date | null;
  actualWorkHours: number;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  overtimeHours: number;
  status: AttendanceSummaryStatus;
}

@Injectable()
export class AttendanceSummaryService {
  private readonly logger = new Logger(AttendanceSummaryService.name);
  private readonly periodUnlockGuards: PeriodUnlockGuard[] = [];

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantService: TenantService,
    private readonly employeeService: EmployeeService,
    private readonly shiftService: ShiftService,
    private readonly notificationService: NotificationService,
    private readonly auditService: AuditService,
  ) {}

  /**
   * Cho phép Phân hệ Lương (PayrollModule) đăng ký hook chặn mở khóa kỳ công
   * khi bảng lương đã chốt cứng mà không tạo phụ thuộc vòng (DIP).
   */
  registerPeriodUnlockGuard(guard: PeriodUnlockGuard): void {
    this.periodUnlockGuards.push(guard);
  }

  // ───────────────────────── A4: Động cơ Tính Tổng hợp Công Ngày ─────────────────────────

  async recalculateDailySummary(
    data: RecalculateDailySummaryJobData,
  ): Promise<DailyAttendanceSummaryView> {
    const [employee, tenantOverview] = await Promise.all([
      this.employeeService.getEmployeeOrThrow(data.tenantId, data.employeeId),
      this.tenantService.getSettings(data.tenantId),
    ]);

    const shift = data.shiftId
      ? await this.shiftService.getShiftForAttendanceSummary(
          data.tenantId,
          data.shiftId,
        )
      : null;

    const effectiveBranchId = shift?.branchId ?? data.branchId;
    const branch = await this.tenantService.getActiveBranchOrThrow(
      data.tenantId,
      effectiveBranchId,
    );

    const resolvedShiftId = shift?.id ?? null;
    const resolvedDateYmd = shift
      ? toBranchTime(shift.startTime, branch.timezone).format('YYYY-MM-DD')
      : data.dateYmd;
    const dateDb = this.parseYmdOrThrow(resolvedDateYmd, 'date');

    const { dayStartUtc, dayEndUtc } = this.getLocalDayBoundsUtc(
      resolvedDateYmd,
      branch.timezone,
    );

    const holiday = await this.tenantService.findHolidayOnDate(
      data.tenantId,
      branch.id,
      dateDb,
    );

    const lockKey = `att-summary:${employee.id}:${resolvedDateYmd}`;

    const saved = await this.prisma.withAdvisoryLock(lockKey, async (tx) => {
      const existing = await tx.dailyAttendanceSummary.findFirst({
        where: {
          tenantId: data.tenantId,
          employeeId: employee.id,
          date: dateDb,
          shiftId: resolvedShiftId,
        },
      });

      const events = await tx.attendanceEvent.findMany({
        where: resolvedShiftId
          ? {
              tenantId: data.tenantId,
              employeeId: employee.id,
              shiftId: resolvedShiftId,
              eventType: { not: AttendanceEventType.manager_adjust },
            }
          : {
              tenantId: data.tenantId,
              employeeId: employee.id,
              shiftId: null,
              occurredAt: {
                gte: dayStartUtc,
                lte: dayEndUtc,
              },
              eventType: { not: AttendanceEventType.manager_adjust },
            },
        orderBy: [{ occurredAt: 'asc' }, { recordedAt: 'asc' }],
      });

      // Bảo toàn kết quả Quản lý đã điều chỉnh tay nếu không có sự kiện Kiosk mới hơn
      if (existing) {
        const latestAdjustment = await tx.attendanceAdjustment.findFirst({
          where: {
            tenantId: data.tenantId,
            summaryId: existing.id,
          },
          orderBy: { createdAt: 'desc' },
          select: { createdAt: true },
        });

        if (latestAdjustment) {
          const latestRawEventTime = events.reduce<number>(
            (maxMs, ev) => Math.max(maxMs, ev.recordedAt.getTime()),
            0,
          );
          if (latestRawEventTime <= latestAdjustment.createdAt.getTime()) {
            return existing;
          }
        }
      }

      const metrics = this.computeMetricsFromEvents({
        events,
        shift,
        branch,
        dateYmd: resolvedDateYmd,
        autoClockoutHours: tenantOverview.settings.autoClockoutHours,
        isHoliday: Boolean(holiday),
        existingStatus: existing?.status ?? null,
      });

      const now = nowUtc();
      const summaryRow = existing
        ? await tx.dailyAttendanceSummary.update({
            where: { id: existing.id },
            data: {
              branchId: branch.id,
              firstCheckIn: metrics.firstCheckIn,
              lastCheckOut: metrics.lastCheckOut,
              actualWorkHours: metrics.actualWorkHours,
              lateMinutes: metrics.lateMinutes,
              earlyLeaveMinutes: metrics.earlyLeaveMinutes,
              overtimeHours: metrics.overtimeHours,
              status: metrics.status,
              rebuiltAt: now,
            },
          })
        : await tx.dailyAttendanceSummary.create({
            data: {
              tenantId: data.tenantId,
              branchId: branch.id,
              employeeId: employee.id,
              shiftId: resolvedShiftId,
              date: dateDb,
              firstCheckIn: metrics.firstCheckIn,
              lastCheckOut: metrics.lastCheckOut,
              actualWorkHours: metrics.actualWorkHours,
              lateMinutes: metrics.lateMinutes,
              earlyLeaveMinutes: metrics.earlyLeaveMinutes,
              overtimeHours: metrics.overtimeHours,
              status: metrics.status,
              rebuiltAt: now,
            },
          });

      if (resolvedShiftId && metrics.firstCheckIn && metrics.lastCheckOut) {
        await this.shiftService.markShiftCompletedFromAttendance(
          data.tenantId,
          resolvedShiftId,
          tx,
        );
      }

      return summaryRow;
    });

    return this.toSummaryView(saved);
  }

  // ───────────────────────── A5: Tra cứu Bảng Tổng hợp Công Ngày ─────────────────────────

  async listDailySummaries(
    tenantId: string,
    actor: AuthenticatedUser,
    query: FilterDailySummaryDto,
  ): Promise<PaginatedResult<DailyAttendanceSummaryView>> {
    let startDateDb: Date | undefined;
    let endDateDb: Date | undefined;

    if (query.startDate) {
      startDateDb = this.parseYmdOrThrow(query.startDate, 'startDate');
    }
    if (query.endDate) {
      endDateDb = this.parseYmdOrThrow(query.endDate, 'endDate');
    }
    if (startDateDb && endDateDb) {
      this.assertValidDateSpan(
        startDateDb,
        endDateDb,
        MAX_SUMMARY_QUERY_DAYS,
      );
    }

    const isPrivileged = this.hasAnyManagementOrAccountingRole(actor);
    const where: Prisma.DailyAttendanceSummaryWhereInput = {
      tenantId,
      ...(query.status ? { status: query.status } : {}),
      ...(startDateDb || endDateDb
        ? {
            date: {
              ...(startDateDb ? { gte: startDateDb } : {}),
              ...(endDateDb ? { lte: endDateDb } : {}),
            },
          }
        : {}),
      ...(query.missingCheckoutOnly
        ? {
            firstCheckIn: { not: null },
            lastCheckOut: null,
          }
        : {}),
    };

    if (!isPrivileged) {
      if (!actor.employeeId) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Tài khoản của bạn chưa gắn với hồ sơ nhân sự để xem bảng công.',
        );
      }
      if (query.employeeId && query.employeeId !== actor.employeeId) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Nhân viên chỉ được phép xem bảng công của chính mình.',
        );
      }
      where.employeeId = actor.employeeId;
      if (query.branchId) {
        where.branchId = query.branchId;
      }
    } else {
      const scope = this.employeeService.resolveAccessibleBranchIds(actor, [
        BranchRole.owner,
        BranchRole.manager,
        BranchRole.accountant,
      ]);

      if (scope !== 'ALL') {
        if (query.branchId && !scope.includes(query.branchId)) {
          throw new BusinessException(
            ErrorCode.ERR_FORBIDDEN_ROLE,
            'Bạn không có quyền xem bảng công của chi nhánh này.',
          );
        }
        where.branchId = query.branchId ? query.branchId : { in: scope };
      } else if (query.branchId) {
        where.branchId = query.branchId;
      }

      if (query.employeeId) {
        where.employeeId = query.employeeId;
      }
    }

    const search = query.search?.trim();
    if (query.departmentId || search) {
      where.employee = {
        ...(query.departmentId ? { departmentId: query.departmentId } : {}),
        ...(search
          ? {
              OR: [
                { employeeCode: { contains: search, mode: 'insensitive' } },
                { fullName: { contains: search, mode: 'insensitive' } },
              ],
            }
          : {}),
      };
    }

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.dailyAttendanceSummary.count({ where }),
      this.prisma.dailyAttendanceSummary.findMany({
        where,
        orderBy: [{ date: 'desc' }, { rebuiltAt: 'desc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: {
          employee: {
            select: {
              id: true,
              employeeCode: true,
              fullName: true,
              departmentId: true,
            },
          },
          shift: {
            select: {
              id: true,
              startTime: true,
              endTime: true,
              status: true,
              shiftTemplate: {
                select: {
                  id: true,
                  code: true,
                  name: true,
                  isOvernight: true,
                },
              },
            },
          },
        },
      }),
    ]);

    return {
      items: rows.map((row) => this.toSummaryView(row)),
      meta: PaginationMetaDto.create(total, query.page, query.limit),
    };
  }

  async getDailySummaryDetail(
    tenantId: string,
    actor: AuthenticatedUser,
    summaryId: string,
  ): Promise<DailyAttendanceSummaryDetailView> {
    const row = await this.prisma.dailyAttendanceSummary.findFirst({
      where: { id: summaryId, tenantId },
      include: {
        employee: {
          select: {
            id: true,
            employeeCode: true,
            fullName: true,
            departmentId: true,
          },
        },
        shift: {
          select: {
            id: true,
            startTime: true,
            endTime: true,
            status: true,
            shiftTemplate: {
              select: {
                id: true,
                code: true,
                name: true,
                isOvernight: true,
              },
            },
          },
        },
        adjustments: {
          orderBy: { createdAt: 'desc' },
        },
      },
    });

    if (!row) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy dòng tổng hợp công ngày.',
      );
    }

    if (actor.employeeId !== row.employeeId) {
      this.employeeService.assertEmployeeInBranchScope(actor, row.branchId, [
        BranchRole.owner,
        BranchRole.manager,
        BranchRole.accountant,
      ]);
    }

    const branch = await this.tenantService.getActiveBranchOrThrow(
      tenantId,
      row.branchId,
    );
    const dateYmd = this.formatYmd(row.date);
    const { dayStartUtc, dayEndUtc } = this.getLocalDayBoundsUtc(
      dateYmd,
      branch.timezone,
    );

    const events = await this.prisma.attendanceEvent.findMany({
      where: row.shiftId
        ? {
            tenantId,
            employeeId: row.employeeId,
            shiftId: row.shiftId,
          }
        : {
            tenantId,
            employeeId: row.employeeId,
            shiftId: null,
            OR: [
              {
                occurredAt: {
                  gte: dayStartUtc,
                  lte: dayEndUtc,
                },
              },
              {
                eventType: AttendanceEventType.manager_adjust,
                payload: {
                  path: ['summaryId'],
                  equals: row.id,
                },
              },
            ],
          },
      orderBy: { occurredAt: 'asc' },
    });

    return {
      ...this.toSummaryView(row),
      events,
      adjustments: row.adjustments,
    };
  }

  // ───────────────────────── A6: Quản lý Điều chỉnh / Sửa Công (Append-Only) ─────────────────────────

  async adjustAttendance(
    tenantId: string,
    actor: AuthenticatedUser,
    dto: AdjustAttendanceDto,
  ): Promise<DailyAttendanceSummaryDetailView> {
    let targetSummary: DailyAttendanceSummary | null = null;
    let targetEmployeeId: string;
    let targetBranchId: string;
    let targetDateYmd: string;
    let targetShiftId: string | null = dto.shiftId ?? null;

    if (dto.summaryId) {
      targetSummary = await this.prisma.dailyAttendanceSummary.findFirst({
        where: { id: dto.summaryId, tenantId },
      });
      if (!targetSummary) {
        throw new BusinessException(
          ErrorCode.ERR_NOT_FOUND,
          'Không tìm thấy dòng tổng hợp công cần điều chỉnh.',
        );
      }
      targetEmployeeId = targetSummary.employeeId;
      targetBranchId = targetSummary.branchId;
      targetDateYmd = this.formatYmd(targetSummary.date);
      targetShiftId = targetSummary.shiftId;
    } else {
      if (!dto.employeeId || !dto.date) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          'Vui lòng cung cấp summaryId hoặc cặp (employeeId, date) để điều chỉnh công.',
        );
      }
      const employee = await this.employeeService.getEmployeeOrThrow(
        tenantId,
        dto.employeeId,
      );
      targetEmployeeId = employee.id;
      targetDateYmd = dto.date;
      this.parseYmdOrThrow(targetDateYmd, 'date');

      if (targetShiftId) {
        const shift = await this.shiftService.getShiftForAttendanceSummary(
          tenantId,
          targetShiftId,
        );
        if (!shift || shift.employeeId !== employee.id) {
          throw new BusinessException(
            ErrorCode.ERR_NOT_FOUND,
            'Không tìm thấy ca làm việc tương ứng của nhân sự này.',
          );
        }
        targetBranchId = shift.branchId;
      } else {
        targetBranchId = employee.branchId;
      }
    }

    // Kiểm tra quyền Quản lý / Owner trên đúng chi nhánh
    this.employeeService.assertEmployeeInBranchScope(actor, targetBranchId, [
      BranchRole.owner,
      BranchRole.manager,
    ]);

    // Chặn Manager tự sửa công cho chính bản thân mình (Owner được phép)
    const isOwner = actor.branchRoles.some((r) => r.role === BranchRole.owner);
    if (!isOwner && actor.employeeId && actor.employeeId === targetEmployeeId) {
      throw new BusinessException(
        ErrorCode.ERR_FORBIDDEN_ROLE,
        'Quản lý không được phép tự điều chỉnh bảng công của chính mình.',
      );
    }

    // Kiểm tra kỳ công đã khóa sổ chưa
    await this.assertPeriodUnlocked(tenantId, targetBranchId, targetDateYmd);

    const [branch, tenantOverview, shift] = await Promise.all([
      this.tenantService.getActiveBranchOrThrow(tenantId, targetBranchId),
      this.tenantService.getSettings(tenantId),
      targetShiftId
        ? this.shiftService.getShiftForAttendanceSummary(tenantId, targetShiftId)
        : Promise.resolve(null),
    ]);

    const dateDb = this.parseYmdOrThrow(targetDateYmd, 'date');
    const lockKey = `att-summary:${targetEmployeeId}:${targetDateYmd}`;

    const adjOutcome = await this.prisma.withAdvisoryLock(
      lockKey,
      async (tx) => {
        await this.assertPeriodUnlockedInTx(
          tx,
          tenantId,
          targetBranchId,
          targetDateYmd,
        );

        const existing = targetSummary
          ? await tx.dailyAttendanceSummary.findFirst({
              where: { id: targetSummary.id, tenantId },
            })
          : await tx.dailyAttendanceSummary.findFirst({
              where: {
                tenantId,
                employeeId: targetEmployeeId,
                date: dateDb,
                shiftId: targetShiftId,
              },
            });

        const beforeSnapshot: SummarySnapshot = existing
          ? this.toSnapshot(existing)
          : {
              firstCheckIn: null,
              lastCheckOut: null,
              actualWorkHours: 0,
              lateMinutes: 0,
              earlyLeaveMinutes: 0,
              overtimeHours: 0,
              status: AttendanceSummaryStatus.absent,
            };

        const nextFirstCheckIn =
          dto.firstCheckIn === undefined
            ? (existing?.firstCheckIn ?? null)
            : dto.firstCheckIn === null
              ? null
              : new Date(dto.firstCheckIn);

        const nextLastCheckOut =
          dto.lastCheckOut === undefined
            ? (existing?.lastCheckOut ?? null)
            : dto.lastCheckOut === null
              ? null
              : new Date(dto.lastCheckOut);

        if (
          nextFirstCheckIn &&
          nextLastCheckOut &&
          nextLastCheckOut.getTime() <= nextFirstCheckIn.getTime()
        ) {
          throw new BusinessException(
            ErrorCode.ERR_VALIDATION,
            'Giờ ra (lastCheckOut) phải lớn hơn giờ vào (firstCheckIn).',
          );
        }

        const autoMetrics = this.computeMetricsFromBounds({
          firstCheckIn: nextFirstCheckIn,
          lastCheckOut: nextLastCheckOut,
          shift,
          branch,
          dateYmd: targetDateYmd,
          autoClockoutHours: tenantOverview.settings.autoClockoutHours,
          fallbackStatus: existing?.status ?? AttendanceSummaryStatus.absent,
        });

        const nextActualWorkHours =
          dto.actualWorkHours !== undefined
            ? Number(dto.actualWorkHours.toFixed(2))
            : dto.firstCheckIn !== undefined || dto.lastCheckOut !== undefined
              ? autoMetrics.actualWorkHours
              : Number(existing?.actualWorkHours ?? 0);

        const nextOvertimeHours =
          dto.overtimeHours !== undefined
            ? Number(dto.overtimeHours.toFixed(2))
            : dto.firstCheckIn !== undefined || dto.lastCheckOut !== undefined
              ? autoMetrics.overtimeHours
              : Number(existing?.overtimeHours ?? 0);

        const nextLateMinutes =
          dto.lateMinutes !== undefined
            ? dto.lateMinutes
            : dto.firstCheckIn !== undefined
              ? autoMetrics.lateMinutes
              : (existing?.lateMinutes ?? 0);

        const nextEarlyLeaveMinutes =
          dto.earlyLeaveMinutes !== undefined
            ? dto.earlyLeaveMinutes
            : dto.lastCheckOut !== undefined
              ? autoMetrics.earlyLeaveMinutes
              : (existing?.earlyLeaveMinutes ?? 0);

        const nextStatus =
          dto.status !== undefined
            ? dto.status
            : dto.firstCheckIn !== undefined ||
                dto.lastCheckOut !== undefined ||
                dto.actualWorkHours !== undefined
              ? nextActualWorkHours > 0 || nextFirstCheckIn
                ? nextLateMinutes > 0
                  ? AttendanceSummaryStatus.late
                  : AttendanceSummaryStatus.present
                : autoMetrics.status
              : (existing?.status ?? AttendanceSummaryStatus.present);

        const now = nowUtc();
        const savedSummary = existing
          ? await tx.dailyAttendanceSummary.update({
              where: { id: existing.id },
              data: {
                firstCheckIn: nextFirstCheckIn,
                lastCheckOut: nextLastCheckOut,
                actualWorkHours: nextActualWorkHours,
                overtimeHours: nextOvertimeHours,
                lateMinutes: nextLateMinutes,
                earlyLeaveMinutes: nextEarlyLeaveMinutes,
                status: nextStatus,
                rebuiltAt: now,
              },
            })
          : await tx.dailyAttendanceSummary.create({
              data: {
                tenantId,
                branchId: targetBranchId,
                employeeId: targetEmployeeId,
                shiftId: targetShiftId,
                date: dateDb,
                firstCheckIn: nextFirstCheckIn,
                lastCheckOut: nextLastCheckOut,
                actualWorkHours: nextActualWorkHours,
                overtimeHours: nextOvertimeHours,
                lateMinutes: nextLateMinutes,
                earlyLeaveMinutes: nextEarlyLeaveMinutes,
                status: nextStatus,
                rebuiltAt: now,
              },
            });

        const afterSnapshot = this.toSnapshot(savedSummary);

        const adjustment = await tx.attendanceAdjustment.create({
          data: {
            tenantId,
            summaryId: savedSummary.id,
            adjustedBy: actor.userId,
            reason: dto.reason,
            beforeSnapshot: beforeSnapshot as unknown as Prisma.InputJsonObject,
            afterSnapshot: afterSnapshot as unknown as Prisma.InputJsonObject,
          },
        });

        // Append-Only: Ghi thêm sự kiện kiểm toán manager_adjust, tuyệt đối không sửa sự kiện gốc
        await tx.attendanceEvent.create({
          data: {
            tenantId,
            branchId: targetBranchId,
            employeeId: targetEmployeeId,
            shiftId: targetShiftId,
            eventType: AttendanceEventType.manager_adjust,
            method: AttendanceMethod.manual,
            idempotencyKey: `adj:${adjustment.id}`,
            occurredAt: now,
            recordedAt: now,
            payload: {
              source: 'web_admin_adjustment',
              adjustmentId: adjustment.id,
              summaryId: savedSummary.id,
              adjustedBy: actor.userId,
              reason: dto.reason,
            },
          },
        });

        if (targetShiftId && nextFirstCheckIn && nextLastCheckOut) {
          await this.shiftService.markShiftCompletedFromAttendance(
            tenantId,
            targetShiftId,
            tx,
          );
        }

        return {
          summaryId: savedSummary.id,
          beforeSnapshot,
          afterSnapshot,
        };
      },
    );

    await Promise.all([
      this.auditService.record({
        tenantId,
        actorId: actor.userId,
        action: AuditAction.UPDATE,
        targetTable: AUDIT_TABLES.DAILY_SUMMARIES,
        targetId: adjOutcome.summaryId,
        oldValues: { ...adjOutcome.beforeSnapshot },
        newValues: { ...adjOutcome.afterSnapshot, reason: dto.reason },
      }),
      this.notificationService.notifyEmployees({
        tenantId,
        employeeIds: [targetEmployeeId],
        excludeUserId: actor.userId,
        type: NOTIFICATION_TYPES.ATTENDANCE_ADJUSTED,
        title: `Bảng công ngày ${targetDateYmd} đã được điều chỉnh`,
        body: `Quản lý vừa cập nhật bảng công ngày ${targetDateYmd} của bạn. Lý do: ${dto.reason}`,
        relatedEntityId: adjOutcome.summaryId,
      }),
    ]);

    return this.getDailySummaryDetail(tenantId, actor, adjOutcome.summaryId);
  }

  // ───────────────────────── A7: Khóa sổ & Mở khóa Kỳ công ─────────────────────────

  async listPeriodLocks(
    tenantId: string,
    actor: AuthenticatedUser,
    query: FilterPeriodLockDto,
  ): Promise<PaginatedResult<AttendancePeriodLock>> {
    const scope = this.employeeService.resolveAccessibleBranchIds(actor, [
      BranchRole.owner,
      BranchRole.manager,
      BranchRole.accountant,
    ]);

    if (scope !== 'ALL') {
      if (scope.length === 0) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Bạn không có quyền xem danh sách khóa sổ kỳ công.',
        );
      }
      if (query.branchId && !scope.includes(query.branchId)) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Bạn không có quyền xem khóa sổ kỳ công của chi nhánh này.',
        );
      }
    }

    const where: Prisma.AttendancePeriodLockWhereInput = {
      tenantId,
      ...(query.branchId
        ? { branchId: query.branchId }
        : scope === 'ALL'
          ? {}
          : { branchId: { in: scope } }),
      ...(query.year ? { period: { startsWith: `${query.year}-` } } : {}),
    };

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.attendancePeriodLock.count({ where }),
      this.prisma.attendancePeriodLock.findMany({
        where,
        orderBy: [{ period: 'desc' }, { lockedAt: 'desc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
    ]);

    return {
      items: rows,
      meta: PaginationMetaDto.create(total, query.page, query.limit),
    };
  }

  async lockPeriod(
    tenantId: string,
    actor: AuthenticatedUser,
    dto: LockPeriodDto,
  ): Promise<AttendancePeriodLock> {
    this.employeeService.assertEmployeeInBranchScope(actor, dto.branchId, [
      BranchRole.owner,
      BranchRole.manager,
      BranchRole.accountant,
    ]);

    const branch = await this.tenantService.getActiveBranchOrThrow(
      tenantId,
      dto.branchId,
    );

    const currentPeriod = toBranchTime(nowUtc(), branch.timezone).format(
      'YYYY-MM',
    );
    if (dto.period > currentPeriod) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        `Không thể khóa trước kỳ công của tháng tương lai (${dto.period}).`,
      );
    }

    const existing = await this.prisma.attendancePeriodLock.findUnique({
      where: {
        branchId_period: {
          branchId: dto.branchId,
          period: dto.period,
        },
      },
    });

    if (existing) {
      throw new BusinessException(
        ErrorCode.ERR_CONFLICT,
        `Kỳ công ${dto.period} của chi nhánh này đã được khóa sổ trước đó.`,
      );
    }

    const createdLock = await this.prisma.attendancePeriodLock.create({
      data: {
        tenantId,
        branchId: dto.branchId,
        period: dto.period,
        lockedBy: actor.userId,
        note: dto.note ?? null,
      },
    });

    await this.auditService.record({
      tenantId,
      actorId: actor.userId,
      action: AuditAction.CREATE,
      targetTable: AUDIT_TABLES.ATTENDANCE_PERIOD_LOCKS,
      targetId: createdLock.id,
      newValues: {
        branchId: createdLock.branchId,
        period: createdLock.period,
        note: createdLock.note,
      },
    });

    return createdLock;
  }

  async unlockPeriod(
    tenantId: string,
    actor: AuthenticatedUser,
    lockId: string,
  ): Promise<null> {
    const isOwner = actor.branchRoles.some((r) => r.role === BranchRole.owner);
    if (!isOwner) {
      throw new BusinessException(
        ErrorCode.ERR_FORBIDDEN_ROLE,
        'Chỉ Chủ sở hữu (owner) mới có quyền mở khóa kỳ công đã chốt sổ.',
      );
    }

    const lock = await this.prisma.attendancePeriodLock.findFirst({
      where: { id: lockId, tenantId },
    });

    if (!lock) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy bản ghi khóa sổ kỳ công.',
      );
    }

    if (lock.note?.startsWith(PAYROLL_LOCK_TAG)) {
      throw new BusinessException(
        ErrorCode.ERR_PERIOD_LOCKED,
        `Bảng lương kỳ ${lock.period} đã chốt khóa cứng, cấm mở khóa kỳ công.`,
      );
    }

    for (const guard of this.periodUnlockGuards) {
      const blockedByPayroll = await guard(
        tenantId,
        lock.branchId,
        lock.period,
      );
      if (blockedByPayroll) {
        throw new BusinessException(
          ErrorCode.ERR_PERIOD_LOCKED,
          `Bảng lương kỳ ${lock.period} đã chốt khóa cứng, cấm mở khóa kỳ công.`,
        );
      }
    }

    await this.prisma.attendancePeriodLock.delete({
      where: { id: lock.id },
    });

    await this.auditService.record({
      tenantId,
      actorId: actor.userId,
      action: AuditAction.DELETE,
      targetTable: AUDIT_TABLES.ATTENDANCE_PERIOD_LOCKS,
      targetId: lock.id,
      oldValues: {
        branchId: lock.branchId,
        period: lock.period,
        note: lock.note,
      },
    });

    return null;
  }

  // ───────────────────────── A8: API Nội bộ cho Phân hệ Leave & Payroll ─────────────────────────

  async isPeriodLocked(
    tenantId: string,
    branchId: string,
    dateOrPeriod: string,
  ): Promise<boolean> {
    const period = this.extractPeriod(dateOrPeriod);
    const lock = await this.prisma.attendancePeriodLock.findFirst({
      where: { tenantId, branchId, period },
      select: { id: true },
    });
    return Boolean(lock);
  }

  async assertPeriodUnlocked(
    tenantId: string,
    branchId: string,
    dateOrPeriod: string,
  ): Promise<void> {
    const period = this.extractPeriod(dateOrPeriod);
    const locked = await this.isPeriodLocked(tenantId, branchId, period);
    if (locked) {
      throw new BusinessException(
        ErrorCode.ERR_PERIOD_LOCKED,
        `Kỳ công ${period} của chi nhánh đã bị khóa sổ, cấm thêm hoặc sửa đổi dữ liệu.`,
      );
    }
  }

  async ensurePeriodLockedForPayroll(
    params: {
      tenantId: string;
      branchId: string;
      period: string;
      lockedBy: string;
      note?: string;
    },
    tx?: Prisma.TransactionClient,
  ): Promise<AttendancePeriodLock> {
    const client = tx ?? this.prisma;
    const taggedNote = `${PAYROLL_LOCK_TAG} ${params.note ?? `Khóa tự động khi chốt bảng lương kỳ ${params.period}`}`.slice(
      0,
      255,
    );

    return client.attendancePeriodLock.upsert({
      where: {
        branchId_period: {
          branchId: params.branchId,
          period: params.period,
        },
      },
      update: {
        note: taggedNote,
      },
      create: {
        tenantId: params.tenantId,
        branchId: params.branchId,
        period: params.period,
        lockedBy: params.lockedBy,
        note: taggedNote,
      },
    });
  }

  /**
   * Được gọi bởi LeaveModule khi đơn nghỉ phép được duyệt để cập nhật các ngày nghỉ sang status = 'leave'.
   */
  async syncApprovedLeaveSummaries(params: {
    tenantId: string;
    branchId: string;
    employeeId: string;
    datesYmd: string[];
  }): Promise<number> {
    let affected = 0;

    for (const dateYmd of params.datesYmd) {
      await this.assertPeriodUnlocked(
        params.tenantId,
        params.branchId,
        dateYmd,
      );
      const dateDb = this.parseYmdOrThrow(dateYmd, 'date');
      const lockKey = `att-summary:${params.employeeId}:${dateYmd}`;

      await this.prisma.withAdvisoryLock(lockKey, async (tx) => {
        const existing = await tx.dailyAttendanceSummary.findFirst({
          where: {
            tenantId: params.tenantId,
            employeeId: params.employeeId,
            date: dateDb,
          },
        });

        if (existing) {
          if (!existing.firstCheckIn) {
            await tx.dailyAttendanceSummary.update({
              where: { id: existing.id },
              data: {
                status: AttendanceSummaryStatus.leave,
                rebuiltAt: nowUtc(),
              },
            });
            affected += 1;
          }
        } else {
          await tx.dailyAttendanceSummary.create({
            data: {
              tenantId: params.tenantId,
              branchId: params.branchId,
              employeeId: params.employeeId,
              shiftId: null,
              date: dateDb,
              status: AttendanceSummaryStatus.leave,
              rebuiltAt: nowUtc(),
            },
          });
          affected += 1;
        }
      });
    }

    return affected;
  }

  /**
   * Được gọi bởi LeaveModule (Luồng L5 - D4) khi Quản lý thu hồi một đơn nghỉ phép đã duyệt
   * (chưa tới ngày nghỉ) để gỡ bỏ các dòng công trạng thái 'leave' đã sinh trước đó.
   */
  async revertLeaveSummaries(params: {
    tenantId: string;
    branchId: string;
    employeeId: string;
    datesYmd: string[];
  }): Promise<number> {
    const branch = await this.tenantService.getActiveBranchOrThrow(
      params.tenantId,
      params.branchId,
    );
    let reverted = 0;

    for (const dateYmd of params.datesYmd) {
      await this.assertPeriodUnlocked(
        params.tenantId,
        params.branchId,
        dateYmd,
      );
      const dateDb = this.parseYmdOrThrow(dateYmd, 'date');
      const holiday = await this.tenantService.findHolidayOnDate(
        params.tenantId,
        branch.id,
        dateDb,
      );
      const lockKey = `att-summary:${params.employeeId}:${dateYmd}`;

      await this.prisma.withAdvisoryLock(lockKey, async (tx) => {
        const rows = await tx.dailyAttendanceSummary.findMany({
          where: {
            tenantId: params.tenantId,
            employeeId: params.employeeId,
            date: dateDb,
            status: AttendanceSummaryStatus.leave,
          },
          include: {
            _count: { select: { adjustments: true } },
          },
        });

        for (const row of rows) {
          if (
            !row.firstCheckIn &&
            row.shiftId === null &&
            row._count.adjustments === 0
          ) {
            await tx.dailyAttendanceSummary.delete({
              where: { id: row.id },
            });
            reverted += 1;
          } else if (!row.firstCheckIn) {
            const nextStatus = holiday
              ? AttendanceSummaryStatus.holiday
              : !row.shiftId && this.isWeeklyOffDay(dateYmd, branch)
                ? AttendanceSummaryStatus.off
                : AttendanceSummaryStatus.absent;

            await tx.dailyAttendanceSummary.update({
              where: { id: row.id },
              data: {
                status: nextStatus,
                rebuiltAt: nowUtc(),
              },
            });
            reverted += 1;
          }
        }
      });
    }

    return reverted;
  }

  /**
   * Trả về toàn bộ dòng tổng hợp công thuộc biên chế chi nhánh B trong khoảng [periodStart..periodEnd]:
   * - Ca có shift.homeBranchId = B (gồm cả ca làm tại B lẫn ca cử đi hỗ trợ tạm thời ở chi nhánh khác)
   * - Hoặc dòng công không gắn ca / nghỉ phép có branchId = B.
   */
  async getBranchAttributedSummariesForPayroll(params: {
    tenantId: string;
    branchId: string;
    periodStart: Date;
    periodEnd: Date;
    employeeIds: string[];
  }): Promise<DailyAttendanceSummaryView[]> {
    if (params.employeeIds.length === 0) {
      return [];
    }

    const rows = await this.prisma.dailyAttendanceSummary.findMany({
      where: {
        tenantId: params.tenantId,
        employeeId: { in: params.employeeIds },
        date: {
          gte: params.periodStart,
          lte: params.periodEnd,
        },
        OR: [
          { shift: { homeBranchId: params.branchId } },
          { shiftId: null, branchId: params.branchId },
        ],
      },
      include: {
        shift: {
          select: {
            id: true,
            startTime: true,
            endTime: true,
            status: true,
            shiftTemplate: {
              select: {
                id: true,
                code: true,
                name: true,
                isOvernight: true,
              },
            },
          },
        },
      },
      orderBy: [{ date: 'asc' }, { rebuiltAt: 'asc' }],
    });

    return rows.map((row) => this.toSummaryView(row));
  }

  /**
   * Được gọi bởi PayrollModule để lấy dữ liệu công chuẩn xác của toàn bộ nhân sự thuộc chi nhánh
   * trong kỳ YYYY-MM (bao gồm cả các ca nhân sự đi làm hỗ trợ ở chi nhánh khác).
   */
  async getPeriodSummariesForPayroll(
    tenantId: string,
    homeBranchId: string,
    period: string,
  ): Promise<PayrollEmployeePeriodSummary[]> {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        `Định dạng kỳ lương (${period}) không hợp lệ, yêu cầu YYYY-MM.`,
      );
    }

    const [yearStr, monthStr] = period.split('-');
    const year = Number.parseInt(yearStr!, 10);
    const month = Number.parseInt(monthStr!, 10);
    const startDate = new Date(Date.UTC(year, month - 1, 1));
    const endDate = new Date(Date.UTC(year, month, 0));

    const employees = await this.employeeService.listActiveEmployeesByBranch(
      tenantId,
      homeBranchId,
    );

    if (employees.length === 0) {
      return [];
    }

    const employeeIds = employees.map((e) => e.id);
    const rows = await this.prisma.dailyAttendanceSummary.findMany({
      where: {
        tenantId,
        employeeId: { in: employeeIds },
        date: {
          gte: startDate,
          lte: endDate,
        },
      },
      orderBy: [{ date: 'asc' }, { rebuiltAt: 'asc' }],
    });

    const grouped = new Map<string, DailyAttendanceSummary[]>();
    for (const row of rows) {
      const list = grouped.get(row.employeeId) ?? [];
      list.push(row);
      grouped.set(row.employeeId, list);
    }

    return employees.map((emp) => {
      const empRows = grouped.get(emp.id) ?? [];
      let totalWorkHours = 0;
      let totalOvertimeHours = 0;
      let totalLateMinutes = 0;
      let totalEarlyLeaveMinutes = 0;
      const presentDates = new Set<string>();
      const lateDates = new Set<string>();
      const absentDates = new Set<string>();
      const leaveDates = new Set<string>();
      const holidayDates = new Set<string>();

      for (const r of empRows) {
        const ymd = this.formatYmd(r.date);
        totalWorkHours += Number(r.actualWorkHours);
        totalOvertimeHours += Number(r.overtimeHours);
        totalLateMinutes += r.lateMinutes;
        totalEarlyLeaveMinutes += r.earlyLeaveMinutes;

        if (r.status === AttendanceSummaryStatus.present) {
          presentDates.add(ymd);
        } else if (r.status === AttendanceSummaryStatus.late) {
          lateDates.add(ymd);
        } else if (r.status === AttendanceSummaryStatus.absent) {
          absentDates.add(ymd);
        } else if (r.status === AttendanceSummaryStatus.leave) {
          leaveDates.add(ymd);
        } else if (r.status === AttendanceSummaryStatus.holiday) {
          holidayDates.add(ymd);
        }
      }

      return {
        employeeId: emp.id,
        employeeCode: emp.employeeCode,
        fullName: emp.fullName,
        homeBranchId: emp.branchId,
        totalWorkHours: Number(totalWorkHours.toFixed(2)),
        totalOvertimeHours: Number(totalOvertimeHours.toFixed(2)),
        totalLateMinutes,
        totalEarlyLeaveMinutes,
        presentDays: presentDates.size + lateDates.size,
        lateDays: lateDates.size,
        absentDays: absentDates.size,
        leaveDays: leaveDates.size,
        holidayDays: holidayDates.size,
        summaries: empRows.map((r) => this.toSummaryView(r)),
      };
    });
  }

  // ───────────────────────── Private Calculation Helpers ─────────────────────────

  private computeMetricsFromEvents(params: {
    events: AttendanceEvent[];
    shift: (Shift & { shiftTemplate: ShiftTemplate | null }) | null;
    branch: Branch;
    dateYmd: string;
    autoClockoutHours: number;
    isHoliday: boolean;
    existingStatus: AttendanceSummaryStatus | null;
  }): ComputedMetrics {
    const checkIns = params.events.filter(
      (e) => e.eventType === AttendanceEventType.check_in,
    );
    const firstCheckIn = checkIns[0]?.occurredAt ?? null;

    const checkOuts = firstCheckIn
      ? params.events.filter(
          (e) =>
            e.eventType === AttendanceEventType.check_out &&
            e.occurredAt.getTime() > firstCheckIn.getTime(),
        )
      : [];
    const lastCheckOut =
      checkOuts.length > 0
        ? (checkOuts[checkOuts.length - 1]?.occurredAt ?? null)
        : null;

    const actualBreakMinutes = this.computeActualBreakMinutes(
      params.events,
      firstCheckIn,
      lastCheckOut,
    );

    let fallbackStatus: AttendanceSummaryStatus =
      AttendanceSummaryStatus.absent;
    if (params.existingStatus === AttendanceSummaryStatus.leave) {
      fallbackStatus = AttendanceSummaryStatus.leave;
    } else if (params.isHoliday) {
      fallbackStatus = AttendanceSummaryStatus.holiday;
    } else if (
      !params.shift &&
      this.isWeeklyOffDay(params.dateYmd, params.branch)
    ) {
      fallbackStatus = AttendanceSummaryStatus.off;
    }

    return this.computeMetricsFromBounds({
      firstCheckIn,
      lastCheckOut,
      actualBreakMinutes,
      shift: params.shift,
      branch: params.branch,
      dateYmd: params.dateYmd,
      autoClockoutHours: params.autoClockoutHours,
      fallbackStatus,
    });
  }

  private computeMetricsFromBounds(params: {
    firstCheckIn: Date | null;
    lastCheckOut: Date | null;
    actualBreakMinutes?: number;
    shift: (Shift & { shiftTemplate: ShiftTemplate | null }) | null;
    branch: Branch;
    dateYmd: string;
    autoClockoutHours: number;
    fallbackStatus: AttendanceSummaryStatus;
  }): ComputedMetrics {
    const { firstCheckIn, lastCheckOut, shift } = params;
    const actualBreak = params.actualBreakMinutes ?? 0;

    if (!firstCheckIn) {
      return {
        firstCheckIn: null,
        lastCheckOut: null,
        actualWorkHours: 0,
        lateMinutes: 0,
        earlyLeaveMinutes: 0,
        overtimeHours: 0,
        status: params.fallbackStatus,
      };
    }

    const lateMinutes = shift
      ? calculateLateMinutes(
          firstCheckIn,
          shift.startTime,
          shift.shiftTemplate?.allowLateMinutes ?? 0,
        )
      : 0;

    const status: AttendanceSummaryStatus =
      lateMinutes > 0
        ? AttendanceSummaryStatus.late
        : AttendanceSummaryStatus.present;

    if (!lastCheckOut || lastCheckOut.getTime() <= firstCheckIn.getTime()) {
      return {
        firstCheckIn,
        lastCheckOut: null,
        actualWorkHours: 0,
        lateMinutes,
        earlyLeaveMinutes: 0,
        overtimeHours: 0,
        status,
      };
    }

    const earlyLeaveMinutes = shift
      ? calculateEarlyLeaveMinutes(
          lastCheckOut,
          shift.endTime,
          shift.shiftTemplate?.allowEarlyLeaveMinutes ?? 0,
        )
      : 0;

    // Chống việc đến sớm ngồi chờ trước ca được cộng nhầm thành Overtime
    const effectiveCheckIn =
      shift && firstCheckIn.getTime() < shift.startTime.getTime()
        ? shift.startTime
        : firstCheckIn;

    let grossMinutes = Math.max(
      0,
      Math.floor((lastCheckOut.getTime() - effectiveCheckIn.getTime()) / 60_000),
    );

    if (!shift) {
      grossMinutes = Math.min(grossMinutes, params.autoClockoutHours * 60);
    }

    const templateBreak = shift?.shiftTemplate?.breakDurationMinutes ?? 0;
    const effectiveBreakMinutes =
      grossMinutes > templateBreak * 2
        ? Math.max(actualBreak, templateBreak)
        : actualBreak;

    const netMinutes = Math.max(0, grossMinutes - effectiveBreakMinutes);
    const actualWorkHours = Number((netMinutes / 60).toFixed(2));

    let overtimeHours = 0;
    if (shift) {
      const scheduledGrossMinutes = Math.max(
        0,
        Math.floor(
          (shift.endTime.getTime() - shift.startTime.getTime()) / 60_000,
        ),
      );
      const scheduledNetMinutes = Math.max(
        0,
        scheduledGrossMinutes - templateBreak,
      );
      const overtimeMinutes = Math.max(0, netMinutes - scheduledNetMinutes);
      overtimeHours = Number((overtimeMinutes / 60).toFixed(2));
    }

    return {
      firstCheckIn,
      lastCheckOut,
      actualWorkHours,
      lateMinutes,
      earlyLeaveMinutes,
      overtimeHours,
      status,
    };
  }

  private computeActualBreakMinutes(
    events: AttendanceEvent[],
    firstCheckIn: Date | null,
    lastCheckOut: Date | null,
  ): number {
    if (!firstCheckIn || !lastCheckOut) {
      return 0;
    }

    let totalBreakMs = 0;
    let openBreakStart: Date | null = null;

    for (const ev of events) {
      if (
        ev.occurredAt.getTime() < firstCheckIn.getTime() ||
        ev.occurredAt.getTime() > lastCheckOut.getTime()
      ) {
        continue;
      }

      if (
        ev.eventType === AttendanceEventType.break_start &&
        openBreakStart === null
      ) {
        openBreakStart = ev.occurredAt;
      } else if (
        ev.eventType === AttendanceEventType.break_end &&
        openBreakStart !== null
      ) {
        totalBreakMs += Math.max(
          0,
          ev.occurredAt.getTime() - openBreakStart.getTime(),
        );
        openBreakStart = null;
      }
    }

    return Math.floor(totalBreakMs / 60_000);
  }

  private async assertPeriodUnlockedInTx(
    tx: Prisma.TransactionClient,
    tenantId: string,
    branchId: string,
    dateOrPeriod: string,
  ): Promise<void> {
    const period = this.extractPeriod(dateOrPeriod);
    const lock = await tx.attendancePeriodLock.findFirst({
      where: { tenantId, branchId, period },
      select: { id: true },
    });
    if (lock) {
      throw new BusinessException(
        ErrorCode.ERR_PERIOD_LOCKED,
        `Kỳ công ${period} của chi nhánh đã bị khóa sổ, cấm thêm hoặc sửa đổi dữ liệu.`,
      );
    }
  }

  private isWeeklyOffDay(dateYmd: string, branch: Branch): boolean {
    const tz = branch.timezone || DEFAULT_TIMEZONE;
    const dow = dayjs.tz(dateYmd, 'YYYY-MM-DD', tz).day();
    const raw = branch.weeklyOffDays;
    if (!Array.isArray(raw)) {
      return false;
    }
    return raw.some((d) => typeof d === 'number' && d === dow);
  }

  private getLocalDayBoundsUtc(
    dateYmd: string,
    tzName?: string,
  ): { dayStartUtc: Date; dayEndUtc: Date } {
    const tz = tzName || DEFAULT_TIMEZONE;
    const startLocal = dayjs.tz(`${dateYmd} 00:00:00`, tz).startOf('day');
    const endLocal = startLocal.endOf('day');
    return {
      dayStartUtc: startLocal.utc().toDate(),
      dayEndUtc: endLocal.utc().toDate(),
    };
  }

  private hasAnyManagementOrAccountingRole(actor: AuthenticatedUser): boolean {
    return actor.branchRoles.some(
      (r) =>
        r.role === BranchRole.owner ||
        r.role === BranchRole.manager ||
        r.role === BranchRole.accountant,
    );
  }

  private extractPeriod(dateOrPeriod: string): string {
    const trimmed = dateOrPeriod.trim();
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(trimmed)) {
      return trimmed;
    }
    if (/^\d{4}-(0[1-9]|1[0-2])-\d{2}/.test(trimmed)) {
      return trimmed.slice(0, 7);
    }
    throw new BusinessException(
      ErrorCode.ERR_VALIDATION,
      `Chuỗi kỳ công / ngày (${dateOrPeriod}) không hợp lệ.`,
    );
  }

  private parseYmdOrThrow(ymd: string, label: string): Date {
    const parsed = new Date(`${ymd}T00:00:00.000Z`);
    if (
      Number.isNaN(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== ymd
    ) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        `Ngày ${label} (${ymd}) không hợp lệ.`,
      );
    }
    return parsed;
  }

  private formatYmd(date: Date): string {
    return date.toISOString().slice(0, 10);
  }

  private assertValidDateSpan(start: Date, end: Date, maxDays: number): void {
    if (end.getTime() < start.getTime()) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'endDate phải lớn hơn hoặc bằng startDate.',
      );
    }
    const diffDays =
      Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
    if (diffDays > maxDays) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        `Khoảng thời gian truy vấn không được vượt quá ${maxDays} ngày.`,
      );
    }
  }

  private toSnapshot(row: DailyAttendanceSummary): SummarySnapshot {
    return {
      firstCheckIn: row.firstCheckIn ? row.firstCheckIn.toISOString() : null,
      lastCheckOut: row.lastCheckOut ? row.lastCheckOut.toISOString() : null,
      actualWorkHours: Number(row.actualWorkHours),
      lateMinutes: row.lateMinutes,
      earlyLeaveMinutes: row.earlyLeaveMinutes,
      overtimeHours: Number(row.overtimeHours),
      status: row.status,
    };
  }

  private toSummaryView(
    row: DailyAttendanceSummary & {
      employee?: {
        id: string;
        employeeCode: string;
        fullName: string;
        departmentId: string | null;
      };
      shift?: {
        id: string;
        startTime: Date;
        endTime: Date;
        status: string;
        shiftTemplate: {
          id: string;
          code: string;
          name: string;
          isOvernight: boolean;
        } | null;
      } | null;
    },
  ): DailyAttendanceSummaryView {
    return {
      id: row.id,
      tenantId: row.tenantId,
      branchId: row.branchId,
      employeeId: row.employeeId,
      shiftId: row.shiftId,
      date: this.formatYmd(row.date),
      firstCheckIn: row.firstCheckIn,
      lastCheckOut: row.lastCheckOut,
      actualWorkHours: Number(row.actualWorkHours),
      lateMinutes: row.lateMinutes,
      earlyLeaveMinutes: row.earlyLeaveMinutes,
      overtimeHours: Number(row.overtimeHours),
      status: row.status,
      rebuiltAt: row.rebuiltAt,
      ...(row.employee ? { employee: row.employee } : {}),
      ...(row.shift !== undefined ? { shift: row.shift } : {}),
    };
  }
}

/**
 * BullMQ Worker chạy ngầm xử lý hàng đợi tổng hợp công ngày (QUEUE_NAMES.ATTENDANCE_SUMMARY).
 */
@Processor(QUEUE_NAMES.ATTENDANCE_SUMMARY, {
  drainDelay: 5,
  stalledInterval: 60_000,
})
export class AttendanceSummaryProcessor extends WorkerHost {
  private readonly logger = new Logger(AttendanceSummaryProcessor.name);

  constructor(
    private readonly attendanceSummaryService: AttendanceSummaryService,
  ) {
    super();
  }

  async process(
    job: Job<RecalculateDailySummaryJobData>,
  ): Promise<DailyAttendanceSummaryView | null> {
    if (job.name !== JOB_NAMES.RECALCULATE_DAILY_SUMMARY) {
      this.logger.warn(`Bỏ qua job không xác định: ${job.name}`);
      return null;
    }

    return this.attendanceSummaryService.recalculateDailySummary(job.data);
  }
}
