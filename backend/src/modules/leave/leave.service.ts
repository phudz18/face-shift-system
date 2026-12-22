import { Injectable } from '@nestjs/common';
import {
  AuditAction,
  BranchRole,
  LeaveCategory,
  LeaveStatus,
  Prisma,
  type Branch,
  type Employee,
  type EmployeeLeaveBalance,
  type Holiday,
  type LeaveRequest,
  type Shift,
  type ShiftTemplate,
} from '@prisma/client';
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
import { nowUtc, toBranchTime } from '../../common/utils/date-time.util.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import { AttendanceSummaryService } from '../attendance/attendance-summary.service.js';
import { AuditService } from '../audit/audit.service.js';
import { AUDIT_TABLES } from '../audit/dto/filter-audit-log.dto.js';
import { EmployeeService } from '../employee/employee.service.js';
import { NOTIFICATION_TYPES } from '../notification/dto/filter-notification.dto.js';
import { NotificationService } from '../notification/notification.service.js';
import { ShiftService } from '../shift/shift.service.js';
import { TenantService } from '../tenant/tenant.service.js';
import type {
  CreateLeaveRequestDto,
  FilterLeaveBalanceDto,
  FilterLeaveRequestDto,
  UpsertLeaveBalanceDto,
} from './dto/create-leave-request.dto.js';
import type {
  CancelLeaveRequestDto,
  ReviewLeaveDto,
} from './dto/review-leave.dto.js';

dayjs.extend(utc);
dayjs.extend(timezone);

const DEFAULT_ANNUAL_LEAVE_DAYS = 12;
const MAX_STANDARD_LEAVE_CALENDAR_DAYS = 31;
const MAX_MATERNITY_LEAVE_CALENDAR_DAYS = 186;
const MAX_SICK_RETROACTIVE_DAYS = 7;

export interface LeaveBalanceView {
  id: string | null;
  isPersisted: boolean;
  tenantId: string;
  branchId: string;
  employeeId: string;
  employeeCode: string;
  fullName: string;
  year: number;
  totalAccrued: number;
  usedDays: number;
  pendingDays: number;
  remainingDays: number;
  updatedAt: Date | null;
}

export interface ConflictingShiftSummary {
  id: string;
  branchId: string;
  businessDate: string;
  startTime: Date;
  endTime: Date;
  status: string;
  templateName: string | null;
  templateCode: string | null;
}

export interface LeaveRequestView {
  id: string;
  tenantId: string;
  branchId: string;
  employeeId: string;
  category: LeaveCategory;
  startDate: string;
  endDate: string;
  durationDays: number;
  status: LeaveStatus;
  reason: string;
  approvedBy: string | null;
  reviewNote: string | null;
  reviewedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  employee?: {
    id: string;
    employeeCode: string;
    fullName: string;
    departmentId: string | null;
  };
}

export interface LeaveRequestDetailView extends LeaveRequestView {
  conflictingShifts: ConflictingShiftSummary[];
}

export interface PayrollEmployeeLeaveSummary {
  employeeId: string;
  annualDays: number;
  sickDays: number;
  maternityDays: number;
  unpaidDays: number;
  otherDays: number;
  paidLeaveDays: number;
  unpaidLeaveDays: number;
}

interface DurationComputationResult {
  durationDays: number;
  countedDatesYmd: string[];
  allCalendarDatesYmd: string[];
  conflictingShifts: ConflictingShiftSummary[];
}

@Injectable()
export class LeaveService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantService: TenantService,
    private readonly employeeService: EmployeeService,
    private readonly shiftService: ShiftService,
    private readonly attendanceSummaryService: AttendanceSummaryService,
    private readonly notificationService: NotificationService,
    private readonly auditService: AuditService,
  ) {}

  // ───────────────────────── L1: Quỹ Phép Năm (Xem CQS & Thiết lập) ─────────────────────────

  async listLeaveBalances(
    tenantId: string,
    actor: AuthenticatedUser,
    query: FilterLeaveBalanceDto,
  ): Promise<PaginatedResult<LeaveBalanceView>> {
    const targetYear = query.year ?? nowUtc().getUTCFullYear();
    const isPrivileged = this.hasManagementOrAccountingRole(actor);

    if (!isPrivileged) {
      if (!actor.employeeId) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Tài khoản của bạn chưa gắn với hồ sơ nhân sự để xem quỹ phép.',
        );
      }
      if (query.employeeId && query.employeeId !== actor.employeeId) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Nhân viên chỉ được phép xem quỹ phép năm của chính mình.',
        );
      }

      const employee = await this.employeeService.getEmployeeOrThrow(
        tenantId,
        actor.employeeId,
      );
      const balanceRow = await this.prisma.employeeLeaveBalance.findUnique({
        where: {
          employeeId_year: {
            employeeId: employee.id,
            year: targetYear,
          },
        },
      });

      const item = this.toLeaveBalanceView(employee, targetYear, balanceRow);
      return {
        items: [item],
        meta: PaginationMetaDto.create(1, 1, query.limit),
      };
    }

    const scope = this.employeeService.resolveAccessibleBranchIds(actor, [
      BranchRole.owner,
      BranchRole.manager,
      BranchRole.accountant,
    ]);

    if (scope !== 'ALL') {
      if (query.branchId && !scope.includes(query.branchId)) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Bạn không có quyền xem quỹ phép của chi nhánh này.',
        );
      }
    }

    const { total, employees } =
      await this.employeeService.listEmployeesPaginatedForInternal({
        tenantId,
        branchScope: scope,
        branchId: query.branchId,
        employeeId: query.employeeId,
        search: query.search,
        page: query.page,
        limit: query.limit,
      });

    const balances =
      employees.length > 0
        ? await this.prisma.employeeLeaveBalance.findMany({
            where: {
              tenantId,
              year: targetYear,
              employeeId: { in: employees.map((e) => e.id) },
            },
          })
        : [];

    const balanceMap = new Map<string, EmployeeLeaveBalance>(
      balances.map((b) => [b.employeeId, b]),
    );

    const items = employees.map((emp) =>
      this.toLeaveBalanceView(emp, targetYear, balanceMap.get(emp.id) ?? null),
    );

    return {
      items,
      meta: PaginationMetaDto.create(total, query.page, query.limit),
    };
  }

  async upsertLeaveBalance(
    tenantId: string,
    actor: AuthenticatedUser,
    employeeId: string,
    year: number,
    dto: UpsertLeaveBalanceDto,
  ): Promise<LeaveBalanceView> {
    if (!Number.isInteger(year) || year < 2000 || year > 2100) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Năm quỹ phép (year) phải là số nguyên trong khoảng 2000..2100.',
      );
    }

    this.assertHalfDayStep(dto.totalAccrued, 'totalAccrued');

    const employee = await this.employeeService.getEmployeeOrThrow(
      tenantId,
      employeeId,
    );

    this.employeeService.assertEmployeeInBranchScope(actor, employee.branchId, [
      BranchRole.owner,
      BranchRole.manager,
    ]);

    const isOwner = this.isOwner(actor);
    if (!isOwner && actor.employeeId && actor.employeeId === employee.id) {
      throw new BusinessException(
        ErrorCode.ERR_FORBIDDEN_ROLE,
        'Quản lý không được phép tự chỉnh sửa quỹ phép năm của chính mình.',
      );
    }

    const lockKey = `leave-balance:${employee.id}:${year}`;
    const saved = await this.prisma.withAdvisoryLock(lockKey, async (tx) => {
      const existing = await tx.employeeLeaveBalance.findUnique({
        where: {
          employeeId_year: {
            employeeId: employee.id,
            year,
          },
        },
      });

      const usedDays = existing ? Number(existing.usedDays) : 0;
      const pendingDays = existing ? Number(existing.pendingDays) : 0;
      const committed = this.roundToTenth(usedDays + pendingDays);

      if (dto.totalAccrued < committed) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          `Tổng phép cấp (${dto.totalAccrued} ngày) không được nhỏ hơn tổng số ngày đã dùng và đang chờ duyệt (${committed} ngày).`,
        );
      }

      const remainingDays = this.roundToTenth(dto.totalAccrued - committed);

      const savedRow = existing
        ? await tx.employeeLeaveBalance.update({
            where: { id: existing.id },
            data: {
              branchId: employee.branchId,
              totalAccrued: dto.totalAccrued,
              remainingDays,
            },
          })
        : await tx.employeeLeaveBalance.create({
            data: {
              tenantId,
              branchId: employee.branchId,
              employeeId: employee.id,
              year,
              totalAccrued: dto.totalAccrued,
              usedDays: 0,
              pendingDays: 0,
              remainingDays: dto.totalAccrued,
            },
          });

      return {
        savedRow,
        wasExisting: Boolean(existing),
        previousAccrued: existing ? Number(existing.totalAccrued) : null,
      };
    });

    await this.auditService.record({
      tenantId,
      actorId: actor.userId,
      action: saved.wasExisting ? AuditAction.UPDATE : AuditAction.CREATE,
      targetTable: AUDIT_TABLES.LEAVE_BALANCES,
      targetId: saved.savedRow.id,
      oldValues: saved.wasExisting
        ? { totalAccrued: saved.previousAccrued }
        : null,
      newValues: {
        employeeId: employee.id,
        year,
        totalAccrued: Number(saved.savedRow.totalAccrued),
        remainingDays: Number(saved.savedRow.remainingDays),
        note: dto.note ?? null,
      },
    });

    return this.toLeaveBalanceView(employee, year, saved.savedRow);
  }

  // ───────────────────────── L2: Nộp Đơn Nghỉ Phép ─────────────────────────

  async createLeaveRequest(
    tenantId: string,
    actor: AuthenticatedUser,
    dto: CreateLeaveRequestDto,
  ): Promise<LeaveRequestDetailView> {
    const targetEmployeeId = dto.employeeId ?? actor.employeeId;
    if (!targetEmployeeId) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Tài khoản chưa gắn hồ sơ nhân sự, vui lòng truyền employeeId cần nộp đơn.',
      );
    }

    const employee = await this.employeeService.getActiveEmployeeOrThrow(
      tenantId,
      targetEmployeeId,
    );

    const isSelfSubmission = actor.employeeId === employee.id;
    const isManagerOrOwnerForBranch = this.canManageBranch(
      actor,
      employee.branchId,
    );

    if (!isSelfSubmission && !isManagerOrOwnerForBranch) {
      throw new BusinessException(
        ErrorCode.ERR_FORBIDDEN_ROLE,
        'Bạn không có quyền nộp đơn nghỉ phép hộ nhân sự thuộc chi nhánh này.',
      );
    }

    const branch = await this.tenantService.getActiveBranchOrThrow(
      tenantId,
      employee.branchId,
    );

    const startDateDb = this.parseYmdOrThrow(dto.startDate, 'startDate');
    const endDateDb = this.parseYmdOrThrow(dto.endDate, 'endDate');

    if (endDateDb.getTime() < startDateDb.getTime()) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Ngày kết thúc (endDate) phải lớn hơn hoặc bằng ngày bắt đầu (startDate).',
      );
    }

    const startYear = startDateDb.getUTCFullYear();
    const endYear = endDateDb.getUTCFullYear();
    if (startYear !== endYear) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Đơn nghỉ phép không được vắt qua 2 năm dương lịch. Vui lòng tách thành 2 đơn riêng cho từng năm.',
      );
    }

    const calendarSpanDays =
      Math.round((endDateDb.getTime() - startDateDb.getTime()) / 86_400_000) +
      1;
    const maxAllowedDays =
      dto.category === LeaveCategory.maternity
        ? MAX_MATERNITY_LEAVE_CALENDAR_DAYS
        : MAX_STANDARD_LEAVE_CALENDAR_DAYS;

    if (calendarSpanDays > maxAllowedDays) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        `Độ dài một đơn nghỉ phép loại "${dto.category}" không được vượt quá ${maxAllowedDays} ngày lịch.`,
      );
    }

    if (dto.halfDay && dto.startDate !== dto.endDate) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Nghỉ nửa ngày (halfDay = true) chỉ áp dụng khi startDate trùng với endDate.',
      );
    }

    // Kiểm tra giới hạn nộp lùi ngày đối với nhân viên tự nộp (staff)
    const todayYmd = toBranchTime(nowUtc(), branch.timezone).format(
      'YYYY-MM-DD',
    );
    const isProxyByManager = !isSelfSubmission && isManagerOrOwnerForBranch;

    if (!isProxyByManager && !this.isOwner(actor)) {
      if (dto.category === LeaveCategory.sick) {
        const minSickYmd = dayjs(todayYmd)
          .subtract(MAX_SICK_RETROACTIVE_DAYS, 'day')
          .format('YYYY-MM-DD');
        if (dto.startDate < minSickYmd) {
          throw new BusinessException(
            ErrorCode.ERR_VALIDATION,
            `Đơn nghỉ ốm chỉ được phép nộp bù lùi tối đa ${MAX_SICK_RETROACTIVE_DAYS} ngày.`,
          );
        }
      } else if (dto.startDate < todayYmd) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          'Không thể tự nộp đơn nghỉ phép cho ngày trong quá khứ.',
        );
      }
    }

    // Kiểm tra khóa sổ kỳ công cho mọi tháng mà khoảng nghỉ chạm tới
    await this.assertAllTouchedPeriodsUnlocked(
      tenantId,
      branch.id,
      dto.startDate,
      dto.endDate,
    );

    const computed = await this.computeLeaveDurationAndConflicts({
      tenantId,
      branch,
      employeeId: employee.id,
      startDateYmd: dto.startDate,
      endDateYmd: dto.endDate,
      halfDay: Boolean(dto.halfDay),
    });

    const lockKey = `leave-balance:${employee.id}:${startYear}`;
    const created = await this.prisma.withAdvisoryLock(lockKey, async (tx) => {
      const overlapping = await tx.leaveRequest.findFirst({
        where: {
          tenantId,
          employeeId: employee.id,
          status: {
            in: [
              LeaveStatus.pending,
              LeaveStatus.approved,
              LeaveStatus.locked,
            ],
          },
          startDate: { lte: endDateDb },
          endDate: { gte: startDateDb },
        },
        select: { id: true, startDate: true, endDate: true, status: true },
      });

      if (overlapping) {
        throw new BusinessException(
          ErrorCode.ERR_CONFLICT,
          `Nhân sự đã có một đơn nghỉ phép (${overlapping.status}) giao với khoảng ngày ${this.formatYmd(overlapping.startDate)}..${this.formatYmd(overlapping.endDate)}.`,
        );
      }

      if (dto.category === LeaveCategory.annual) {
        const balance = await this.getOrInitBalanceInTx(
          tx,
          tenantId,
          employee,
          startYear,
        );
        const currentRemaining = Number(balance.remainingDays);

        if (currentRemaining < computed.durationDays) {
          throw new BusinessException(
            ErrorCode.ERR_VALIDATION,
            `Không đủ số ngày phép năm còn lại: còn ${currentRemaining} ngày, yêu cầu ${computed.durationDays} ngày.`,
          );
        }

        const nextPending = this.roundToTenth(
          Number(balance.pendingDays) + computed.durationDays,
        );
        const nextRemaining = this.roundToTenth(
          Number(balance.totalAccrued) - Number(balance.usedDays) - nextPending,
        );

        await tx.employeeLeaveBalance.update({
          where: { id: balance.id },
          data: {
            pendingDays: nextPending,
            remainingDays: nextRemaining,
          },
        });
      }

      return tx.leaveRequest.create({
        data: {
          tenantId,
          branchId: employee.branchId,
          employeeId: employee.id,
          category: dto.category,
          startDate: startDateDb,
          endDate: endDateDb,
          durationDays: computed.durationDays,
          status: LeaveStatus.pending,
          reason: dto.reason,
        },
        include: {
          employee: {
            select: {
              id: true,
              employeeCode: true,
              fullName: true,
              departmentId: true,
            },
          },
        },
      });
    });

    await this.notificationService.notifyBranchRoles({
      tenantId,
      branchId: employee.branchId,
      roles: [BranchRole.manager, BranchRole.owner],
      excludeUserId: actor.userId,
      type: NOTIFICATION_TYPES.LEAVE_REQUEST_SUBMITTED,
      title: `Đơn xin nghỉ phép mới từ ${employee.fullName} (${employee.employeeCode})`,
      body: `Nhân sự xin nghỉ ${computed.durationDays} ngày (${dto.startDate}..${dto.endDate}). Lý do: ${dto.reason}`,
      relatedEntityId: created.id,
    });

    return {
      ...this.toLeaveRequestView(created),
      conflictingShifts: computed.conflictingShifts,
    };
  }

  // ───────────────────────── L3: Tra cứu Danh sách & Chi tiết Đơn ─────────────────────────

  async listLeaveRequests(
    tenantId: string,
    actor: AuthenticatedUser,
    query: FilterLeaveRequestDto,
  ): Promise<PaginatedResult<LeaveRequestView>> {
    const startDateDb = query.startDate
      ? this.parseYmdOrThrow(query.startDate, 'startDate')
      : undefined;
    const endDateDb = query.endDate
      ? this.parseYmdOrThrow(query.endDate, 'endDate')
      : undefined;

    if (startDateDb && endDateDb && endDateDb.getTime() < startDateDb.getTime()) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'endDate phải lớn hơn hoặc bằng startDate.',
      );
    }

    const isPrivileged = this.hasManagementOrAccountingRole(actor);
    const where: Prisma.LeaveRequestWhereInput = {
      tenantId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.category ? { category: query.category } : {}),
      ...(startDateDb ? { endDate: { gte: startDateDb } } : {}),
      ...(endDateDb ? { startDate: { lte: endDateDb } } : {}),
    };

    if (!isPrivileged) {
      if (!actor.employeeId) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Tài khoản của bạn chưa gắn với hồ sơ nhân sự.',
        );
      }
      if (query.employeeId && query.employeeId !== actor.employeeId) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Nhân viên chỉ được phép xem đơn nghỉ phép của chính mình.',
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
            'Bạn không có quyền xem đơn nghỉ phép của chi nhánh này.',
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
    if (search) {
      where.employee = {
        OR: [
          { employeeCode: { contains: search, mode: 'insensitive' } },
          { fullName: { contains: search, mode: 'insensitive' } },
        ],
      };
    }

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.leaveRequest.count({ where }),
      this.prisma.leaveRequest.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }],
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
        },
      }),
    ]);

    return {
      items: rows.map((row) => this.toLeaveRequestView(row)),
      meta: PaginationMetaDto.create(total, query.page, query.limit),
    };
  }

  async getLeaveRequestDetail(
    tenantId: string,
    actor: AuthenticatedUser,
    requestId: string,
  ): Promise<LeaveRequestDetailView> {
    const row = await this.prisma.leaveRequest.findFirst({
      where: { id: requestId, tenantId },
      include: {
        employee: {
          select: {
            id: true,
            employeeCode: true,
            fullName: true,
            departmentId: true,
          },
        },
      },
    });

    if (!row) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy đơn nghỉ phép.',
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

    const conflictingShifts = await this.findConflictingShifts(
      tenantId,
      branch,
      row.employeeId,
      this.formatYmd(row.startDate),
      this.formatYmd(row.endDate),
    );

    return {
      ...this.toLeaveRequestView(row),
      conflictingShifts,
    };
  }

  // ───────────────────────── L4: Quản lý Duyệt / Từ chối Đơn ─────────────────────────

  async reviewLeaveRequest(
    tenantId: string,
    actor: AuthenticatedUser,
    requestId: string,
    dto: ReviewLeaveDto,
  ): Promise<LeaveRequestDetailView> {
    const leave = await this.prisma.leaveRequest.findFirst({
      where: { id: requestId, tenantId },
    });

    if (!leave) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy đơn nghỉ phép.',
      );
    }

    this.employeeService.assertEmployeeInBranchScope(actor, leave.branchId, [
      BranchRole.owner,
      BranchRole.manager,
    ]);

    if (
      !this.isOwner(actor) &&
      actor.employeeId &&
      actor.employeeId === leave.employeeId
    ) {
      throw new BusinessException(
        ErrorCode.ERR_FORBIDDEN_ROLE,
        'Quản lý không được phép tự duyệt hoặc từ chối đơn nghỉ phép của chính mình.',
      );
    }

    if (leave.status !== LeaveStatus.pending) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        `Chỉ có thể xét duyệt đơn đang ở trạng thái chờ duyệt (hiện tại: "${leave.status}").`,
      );
    }

    const startYmd = this.formatYmd(leave.startDate);
    const endYmd = this.formatYmd(leave.endDate);

    await this.assertAllTouchedPeriodsUnlocked(
      tenantId,
      leave.branchId,
      startYmd,
      endYmd,
    );

    const branch = await this.tenantService.getActiveBranchOrThrow(
      tenantId,
      leave.branchId,
    );

    let countedDatesForSummary: string[] = [];
    let conflictingShifts: ConflictingShiftSummary[] = [];

    if (dto.action === 'approve') {
      // Đảm bảo nhân sự vẫn đang active / probation (chặn duyệt nếu đã nghỉ việc)
      await this.employeeService.getActiveEmployeeOrThrow(
        tenantId,
        leave.employeeId,
      );

      const computed = await this.computeLeaveDurationAndConflicts({
        tenantId,
        branch,
        employeeId: leave.employeeId,
        startDateYmd: startYmd,
        endDateYmd: endYmd,
        halfDay: Number(leave.durationDays) === 0.5 && startYmd === endYmd,
        allowZeroIfNoWorkday: true,
      });

      countedDatesForSummary = computed.countedDatesYmd;
      conflictingShifts = computed.conflictingShifts;

      if (conflictingShifts.length > 0 && !dto.cancelConflictingShifts) {
        throw new BusinessException(
          ErrorCode.ERR_CONFLICT,
          `Nhân sự đang có ${conflictingShifts.length} ca làm việc đã công bố trùng với khoảng ngày nghỉ. Vui lòng bật cancelConflictingShifts = true hoặc sắp xếp đổi ca trước khi duyệt.`,
          conflictingShifts.map(
            (s) =>
              `Ca ${s.templateCode ?? s.id} ngày ${s.businessDate} (${s.startTime.toISOString()} - ${s.endTime.toISOString()})`,
          ),
        );
      }
    }

    const year = leave.startDate.getUTCFullYear();
    const lockKey = `leave-balance:${leave.employeeId}:${year}`;

    await this.prisma.withAdvisoryLock(lockKey, async (tx) => {
      const current = await tx.leaveRequest.findFirst({
        where: { id: leave.id, tenantId },
      });

      if (!current || current.status !== LeaveStatus.pending) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          'Trạng thái đơn nghỉ phép đã thay đổi, vui lòng tải lại dữ liệu.',
        );
      }

      const d = Number(current.durationDays);
      const now = nowUtc();

      if (dto.action === 'reject') {
        if (current.category === LeaveCategory.annual) {
          const bal = await tx.employeeLeaveBalance.findUnique({
            where: {
              employeeId_year: {
                employeeId: current.employeeId,
                year,
              },
            },
          });

          if (bal) {
            const nextPending = this.roundToTenth(
              Math.max(0, Number(bal.pendingDays) - d),
            );
            const nextRemaining = this.roundToTenth(
              Number(bal.totalAccrued) - Number(bal.usedDays) - nextPending,
            );
            await tx.employeeLeaveBalance.update({
              where: { id: bal.id },
              data: {
                pendingDays: nextPending,
                remainingDays: nextRemaining,
              },
            });
          }
        }

        await tx.leaveRequest.update({
          where: { id: current.id },
          data: {
            status: LeaveStatus.rejected,
            approvedBy: actor.userId,
            reviewNote: dto.note ?? null,
            reviewedAt: now,
          },
        });
        return;
      }

      // action === 'approve'
      if (current.category === LeaveCategory.annual) {
        const employee = await this.employeeService.getActiveEmployeeOrThrow(
          tenantId,
          current.employeeId,
        );
        const bal = await this.getOrInitBalanceInTx(
          tx,
          tenantId,
          employee,
          year,
        );
        const nextPending = this.roundToTenth(
          Math.max(0, Number(bal.pendingDays) - d),
        );
        const nextUsed = this.roundToTenth(Number(bal.usedDays) + d);
        const nextRemaining = this.roundToTenth(
          Number(bal.totalAccrued) - nextUsed - nextPending,
        );

        if (nextRemaining < 0) {
          throw new BusinessException(
            ErrorCode.ERR_VALIDATION,
            'Quỹ phép năm còn lại của nhân sự không đủ để hoàn tất phê duyệt.',
          );
        }

        await tx.employeeLeaveBalance.update({
          where: { id: bal.id },
          data: {
            pendingDays: nextPending,
            usedDays: nextUsed,
            remainingDays: nextRemaining,
          },
        });
      }

      if (conflictingShifts.length > 0 && dto.cancelConflictingShifts) {
        await this.shiftService.cancelShiftsForApprovedLeave(
          {
            tenantId,
            shiftIds: conflictingShifts.map((s) => s.id),
          },
          tx,
        );
      }

      await tx.leaveRequest.update({
        where: { id: current.id },
        data: {
          status: LeaveStatus.approved,
          approvedBy: actor.userId,
          reviewNote: dto.note ?? null,
          reviewedAt: now,
        },
      });
    });

    if (dto.action === 'approve' && countedDatesForSummary.length > 0) {
      await this.attendanceSummaryService.syncApprovedLeaveSummaries({
        tenantId,
        branchId: leave.branchId,
        employeeId: leave.employeeId,
        datesYmd: countedDatesForSummary,
      });
    }

    await Promise.all([
      this.auditService.record({
        tenantId,
        actorId: actor.userId,
        action: AuditAction.UPDATE,
        targetTable: AUDIT_TABLES.LEAVE_REQUESTS,
        targetId: leave.id,
        oldValues: { status: LeaveStatus.pending },
        newValues: {
          status:
            dto.action === 'approve'
              ? LeaveStatus.approved
              : LeaveStatus.rejected,
          reviewNote: dto.note ?? null,
        },
      }),
      this.notificationService.notifyEmployees({
        tenantId,
        employeeIds: [leave.employeeId],
        excludeUserId: actor.userId,
        type: NOTIFICATION_TYPES.LEAVE_REQUEST_REVIEWED,
        title:
          dto.action === 'approve'
            ? 'Đơn xin nghỉ phép của bạn đã được phê duyệt'
            : 'Đơn xin nghỉ phép của bạn đã bị từ chối',
        body:
          dto.action === 'approve'
            ? `Đơn nghỉ phép (${startYmd}..${endYmd}) đã được duyệt.${dto.note ? ` Ghi chú: ${dto.note}` : ''}`
            : `Đơn nghỉ phép (${startYmd}..${endYmd}) không được duyệt. Lý do: ${dto.note ?? ''}`,
        relatedEntityId: leave.id,
      }),
    ]);

    return this.getLeaveRequestDetail(tenantId, actor, leave.id);
  }

  // ───────────────────────── L5: Rút Đơn (Pending) / Thu hồi Đơn Đã Duyệt (Approved) ─────────────────────────

  async cancelLeaveRequest(
    tenantId: string,
    actor: AuthenticatedUser,
    requestId: string,
    dto: CancelLeaveRequestDto,
  ): Promise<LeaveRequestDetailView> {
    const leave = await this.prisma.leaveRequest.findFirst({
      where: { id: requestId, tenantId },
    });

    if (!leave) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy đơn nghỉ phép.',
      );
    }

    const startYmd = this.formatYmd(leave.startDate);
    const endYmd = this.formatYmd(leave.endDate);
    const year = leave.startDate.getUTCFullYear();
    const lockKey = `leave-balance:${leave.employeeId}:${year}`;

    // Trường hợp 1: Nhân viên tự rút đơn đang chờ duyệt (pending)
    if (leave.status === LeaveStatus.pending) {
      if (actor.employeeId !== leave.employeeId) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Chỉ nhân sự sở hữu đơn mới có thể tự rút đơn đang chờ duyệt (Quản lý vui lòng dùng thao tác Từ chối đơn).',
        );
      }

      await this.prisma.withAdvisoryLock(lockKey, async (tx) => {
        const current = await tx.leaveRequest.findFirst({
          where: { id: leave.id, tenantId },
        });

        if (!current || current.status !== LeaveStatus.pending) {
          throw new BusinessException(
            ErrorCode.ERR_VALIDATION,
            'Đơn nghỉ phép không còn ở trạng thái chờ duyệt.',
          );
        }

        const d = Number(current.durationDays);
        if (current.category === LeaveCategory.annual) {
          const bal = await tx.employeeLeaveBalance.findUnique({
            where: {
              employeeId_year: {
                employeeId: current.employeeId,
                year,
              },
            },
          });

          if (bal) {
            const nextPending = this.roundToTenth(
              Math.max(0, Number(bal.pendingDays) - d),
            );
            const nextRemaining = this.roundToTenth(
              Number(bal.totalAccrued) - Number(bal.usedDays) - nextPending,
            );
            await tx.employeeLeaveBalance.update({
              where: { id: bal.id },
              data: {
                pendingDays: nextPending,
                remainingDays: nextRemaining,
              },
            });
          }
        }

        await tx.leaveRequest.update({
          where: { id: current.id },
          data: {
            status: LeaveStatus.cancelled,
            reviewNote: dto.note ?? null,
            reviewedAt: nowUtc(),
          },
        });
      });

      return this.getLeaveRequestDetail(tenantId, actor, leave.id);
    }

    // Trường hợp 2 (Quyết định D4): Owner / Manager thu hồi đơn đã duyệt khi chưa tới ngày nghỉ
    if (leave.status === LeaveStatus.approved) {
      this.employeeService.assertEmployeeInBranchScope(actor, leave.branchId, [
        BranchRole.owner,
        BranchRole.manager,
      ]);

      if (
        !this.isOwner(actor) &&
        actor.employeeId &&
        actor.employeeId === leave.employeeId
      ) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Quản lý không được phép tự thu hồi đơn nghỉ phép đã duyệt của chính mình.',
        );
      }

      const trimmedNote = dto.note?.trim() ?? '';
      if (trimmedNote.length < 5) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          'Bắt buộc nhập lý do (note tối thiểu 5 ký tự) khi thu hồi đơn nghỉ phép đã duyệt.',
        );
      }

      const branch = await this.tenantService.getActiveBranchOrThrow(
        tenantId,
        leave.branchId,
      );
      const todayYmd = toBranchTime(nowUtc(), branch.timezone).format(
        'YYYY-MM-DD',
      );

      if (startYmd <= todayYmd) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          'Chỉ có thể thu hồi đơn nghỉ phép đã duyệt trước ngày bắt đầu nghỉ (startDate > hôm nay).',
        );
      }

      await this.assertAllTouchedPeriodsUnlocked(
        tenantId,
        leave.branchId,
        startYmd,
        endYmd,
      );

      await this.prisma.withAdvisoryLock(lockKey, async (tx) => {
        const current = await tx.leaveRequest.findFirst({
          where: { id: leave.id, tenantId },
        });

        if (!current || current.status !== LeaveStatus.approved) {
          throw new BusinessException(
            ErrorCode.ERR_VALIDATION,
            'Đơn nghỉ phép không còn ở trạng thái đã duyệt.',
          );
        }

        const d = Number(current.durationDays);
        if (current.category === LeaveCategory.annual) {
          const bal = await tx.employeeLeaveBalance.findUnique({
            where: {
              employeeId_year: {
                employeeId: current.employeeId,
                year,
              },
            },
          });

          if (bal) {
            const nextUsed = this.roundToTenth(
              Math.max(0, Number(bal.usedDays) - d),
            );
            const nextRemaining = this.roundToTenth(
              Number(bal.totalAccrued) - nextUsed - Number(bal.pendingDays),
            );
            await tx.employeeLeaveBalance.update({
              where: { id: bal.id },
              data: {
                usedDays: nextUsed,
                remainingDays: nextRemaining,
              },
            });
          }
        }

        await tx.leaveRequest.update({
          where: { id: current.id },
          data: {
            status: LeaveStatus.cancelled,
            approvedBy: actor.userId,
            reviewNote: trimmedNote,
            reviewedAt: nowUtc(),
          },
        });
      });

      const allCalendarDates = this.enumerateDatesYmd(startYmd, endYmd);
      await this.attendanceSummaryService.revertLeaveSummaries({
        tenantId,
        branchId: leave.branchId,
        employeeId: leave.employeeId,
        datesYmd: allCalendarDates,
      });

      await Promise.all([
        this.auditService.record({
          tenantId,
          actorId: actor.userId,
          action: AuditAction.UPDATE,
          targetTable: AUDIT_TABLES.LEAVE_REQUESTS,
          targetId: leave.id,
          oldValues: { status: LeaveStatus.approved },
          newValues: {
            status: LeaveStatus.cancelled,
            reviewNote: trimmedNote,
          },
        }),
        this.notificationService.notifyEmployees({
          tenantId,
          employeeIds: [leave.employeeId],
          excludeUserId: actor.userId,
          type: NOTIFICATION_TYPES.LEAVE_REQUEST_REVIEWED,
          title: 'Đơn nghỉ phép đã duyệt của bạn vừa được thu hồi',
          body: `Quản lý đã thu hồi đơn nghỉ phép (${startYmd}..${endYmd}) và hoàn lại quỹ phép. Lý do: ${trimmedNote}`,
          relatedEntityId: leave.id,
        }),
      ]);

      return this.getLeaveRequestDetail(tenantId, actor, leave.id);
    }

    throw new BusinessException(
      ErrorCode.ERR_VALIDATION,
      `Không thể hủy đơn nghỉ phép đang ở trạng thái "${leave.status}".`,
    );
  }

  // ───────────────────────── L6: API Nội bộ cho Phân hệ Payroll ─────────────────────────

  async lockLeavesForPeriod(
    params: {
      tenantId: string;
      branchId: string;
      period: string;
    },
    tx?: Prisma.TransactionClient,
  ): Promise<number> {
    const { periodStart, periodEnd } = this.resolvePeriodBounds(params.period);
    const client = tx ?? this.prisma;

    const updated = await client.leaveRequest.updateMany({
      where: {
        tenantId: params.tenantId,
        branchId: params.branchId,
        status: LeaveStatus.approved,
        startDate: { lte: periodEnd },
        endDate: { gte: periodStart },
      },
      data: {
        status: LeaveStatus.locked,
      },
    });

    return updated.count;
  }

  async listBranchApprovedLeavesInRange(params: {
    tenantId: string;
    branchId: string;
    periodStart: Date;
    periodEnd: Date;
    employeeIds: string[];
  }): Promise<LeaveRequest[]> {
    if (params.employeeIds.length === 0) {
      return [];
    }

    return this.prisma.leaveRequest.findMany({
      where: {
        tenantId: params.tenantId,
        branchId: params.branchId,
        employeeId: { in: params.employeeIds },
        status: { in: [LeaveStatus.approved, LeaveStatus.locked] },
        startDate: { lte: params.periodEnd },
        endDate: { gte: params.periodStart },
      },
      orderBy: { startDate: 'asc' },
    });
  }

  async countBranchPendingLeavesInRange(params: {
    tenantId: string;
    branchId: string;
    periodStart: Date;
    periodEnd: Date;
  }): Promise<number> {
    return this.prisma.leaveRequest.count({
      where: {
        tenantId: params.tenantId,
        branchId: params.branchId,
        status: LeaveStatus.pending,
        startDate: { lte: params.periodEnd },
        endDate: { gte: params.periodStart },
      },
    });
  }

  async getApprovedLeaveDaysForPayroll(
    tenantId: string,
    homeBranchId: string,
    period: string,
  ): Promise<PayrollEmployeeLeaveSummary[]> {
    const { periodStart, periodEnd, periodStartYmd, periodEndYmd } =
      this.resolvePeriodBounds(period);

    const [branch, employees, holidays] = await Promise.all([
      this.tenantService.getActiveBranchOrThrow(tenantId, homeBranchId),
      this.employeeService.listActiveEmployeesByBranch(tenantId, homeBranchId),
      this.tenantService.listHolidaysInRange(
        tenantId,
        homeBranchId,
        this.resolvePeriodBounds(period).periodStart,
        this.resolvePeriodBounds(period).periodEnd,
      ),
    ]);

    if (employees.length === 0) {
      return [];
    }

    const leaves = await this.prisma.leaveRequest.findMany({
      where: {
        tenantId,
        employeeId: { in: employees.map((e) => e.id) },
        status: { in: [LeaveStatus.approved, LeaveStatus.locked] },
        startDate: { lte: periodEnd },
        endDate: { gte: periodStart },
      },
    });

    const summaryMap = new Map<string, PayrollEmployeeLeaveSummary>();
    for (const emp of employees) {
      summaryMap.set(emp.id, {
        employeeId: emp.id,
        annualDays: 0,
        sickDays: 0,
        maternityDays: 0,
        unpaidDays: 0,
        otherDays: 0,
        paidLeaveDays: 0,
        unpaidLeaveDays: 0,
      });
    }

    for (const lv of leaves) {
      const target = summaryMap.get(lv.employeeId);
      if (!target) {
        continue;
      }

      const lvStartYmd = this.formatYmd(lv.startDate);
      const lvEndYmd = this.formatYmd(lv.endDate);

      let daysInPeriod: number;
      if (lvStartYmd >= periodStartYmd && lvEndYmd <= periodEndYmd) {
        daysInPeriod = Number(lv.durationDays);
      } else {
        const clippedStart =
          lvStartYmd < periodStartYmd ? periodStartYmd : lvStartYmd;
        const clippedEnd = lvEndYmd > periodEndYmd ? periodEndYmd : lvEndYmd;
        const dates = this.enumerateDatesYmd(clippedStart, clippedEnd);
        daysInPeriod = dates.filter(
          (ymd) =>
            !this.isDateInHolidays(ymd, holidays) &&
            !this.isWeeklyOffDay(ymd, branch),
        ).length;
      }

      if (lv.category === LeaveCategory.annual) {
        target.annualDays = this.roundToTenth(target.annualDays + daysInPeriod);
        target.paidLeaveDays = this.roundToTenth(
          target.paidLeaveDays + daysInPeriod,
        );
      } else if (lv.category === LeaveCategory.sick) {
        target.sickDays = this.roundToTenth(target.sickDays + daysInPeriod);
      } else if (lv.category === LeaveCategory.maternity) {
        target.maternityDays = this.roundToTenth(
          target.maternityDays + daysInPeriod,
        );
      } else if (lv.category === LeaveCategory.unpaid) {
        target.unpaidDays = this.roundToTenth(target.unpaidDays + daysInPeriod);
        target.unpaidLeaveDays = this.roundToTenth(
          target.unpaidLeaveDays + daysInPeriod,
        );
      } else {
        target.otherDays = this.roundToTenth(target.otherDays + daysInPeriod);
      }
    }

    return [...summaryMap.values()];
  }

  // ───────────────────────── Private Calculation & Helper Methods ─────────────────────────

  private async computeLeaveDurationAndConflicts(params: {
    tenantId: string;
    branch: Branch;
    employeeId: string;
    startDateYmd: string;
    endDateYmd: string;
    halfDay: boolean;
    allowZeroIfNoWorkday?: boolean;
  }): Promise<DurationComputationResult> {
    const startDateDb = this.parseYmdOrThrow(params.startDateYmd, 'startDate');
    const endDateDb = this.parseYmdOrThrow(params.endDateYmd, 'endDate');

    const { rangeStartUtc, rangeEndUtc } = this.getLocalRangeBoundsUtc(
      params.startDateYmd,
      params.endDateYmd,
      params.branch.timezone,
    );

    const [holidays, activeShifts] = await Promise.all([
      this.tenantService.listHolidaysInRange(
        params.tenantId,
        params.branch.id,
        startDateDb,
        endDateDb,
      ),
      this.shiftService.listActiveShiftsForEmployeeInRange({
        tenantId: params.tenantId,
        employeeId: params.employeeId,
        rangeStartUtc,
        rangeEndUtc,
      }),
    ]);

    const conflictingShifts = this.mapConflictingShifts(
      activeShifts,
      params.branch.timezone,
    );
    const shiftBusinessDates = new Set<string>(
      conflictingShifts.map((s) => s.businessDate),
    );

    const allCalendarDatesYmd = this.enumerateDatesYmd(
      params.startDateYmd,
      params.endDateYmd,
    );

    const countedDatesYmd: string[] = [];
    for (const ymd of allCalendarDatesYmd) {
      if (this.isDateInHolidays(ymd, holidays)) {
        continue;
      }
      if (shiftBusinessDates.has(ymd)) {
        countedDatesYmd.push(ymd);
        continue;
      }
      if (this.isWeeklyOffDay(ymd, params.branch)) {
        continue;
      }
      countedDatesYmd.push(ymd);
    }

    if (countedDatesYmd.length === 0 && !params.allowZeroIfNoWorkday) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Khoảng ngày đã chọn không có ngày làm việc nào (toàn bộ là ngày nghỉ lễ hoặc ngày nghỉ hàng tuần).',
      );
    }

    const durationDays = params.halfDay ? 0.5 : countedDatesYmd.length;

    return {
      durationDays,
      countedDatesYmd,
      allCalendarDatesYmd,
      conflictingShifts,
    };
  }

  private async findConflictingShifts(
    tenantId: string,
    branch: Branch,
    employeeId: string,
    startDateYmd: string,
    endDateYmd: string,
  ): Promise<ConflictingShiftSummary[]> {
    const { rangeStartUtc, rangeEndUtc } = this.getLocalRangeBoundsUtc(
      startDateYmd,
      endDateYmd,
      branch.timezone,
    );

    const shifts = await this.shiftService.listActiveShiftsForEmployeeInRange({
      tenantId,
      employeeId,
      rangeStartUtc,
      rangeEndUtc,
    });

    return this.mapConflictingShifts(shifts, branch.timezone);
  }

  private mapConflictingShifts(
    shifts: Array<Shift & { shiftTemplate: ShiftTemplate | null }>,
    tzName: string,
  ): ConflictingShiftSummary[] {
    return shifts.map((s) => ({
      id: s.id,
      branchId: s.branchId,
      businessDate: toBranchTime(s.startTime, tzName).format('YYYY-MM-DD'),
      startTime: s.startTime,
      endTime: s.endTime,
      status: s.status,
      templateName: s.shiftTemplate?.name ?? null,
      templateCode: s.shiftTemplate?.code ?? null,
    }));
  }

  private async getOrInitBalanceInTx(
    tx: Prisma.TransactionClient,
    tenantId: string,
    employee: Employee,
    year: number,
  ): Promise<EmployeeLeaveBalance> {
    const existing = await tx.employeeLeaveBalance.findUnique({
      where: {
        employeeId_year: {
          employeeId: employee.id,
          year,
        },
      },
    });

    if (existing) {
      return existing;
    }

    const defaultAccrued = this.computeDefaultAnnualAccrual(
      employee.employmentStartDate,
      year,
    );

    return tx.employeeLeaveBalance.create({
      data: {
        tenantId,
        branchId: employee.branchId,
        employeeId: employee.id,
        year,
        totalAccrued: defaultAccrued,
        usedDays: 0,
        pendingDays: 0,
        remainingDays: defaultAccrued,
      },
    });
  }

  private computeDefaultAnnualAccrual(
    employmentStartDate: Date,
    year: number,
  ): number {
    const hireYear = employmentStartDate.getUTCFullYear();
    if (hireYear > year) {
      return 0;
    }
    if (hireYear < year) {
      return DEFAULT_ANNUAL_LEAVE_DAYS;
    }

    const hireMonth = employmentStartDate.getUTCMonth() + 1;
    const monthsRemaining = 12 - hireMonth + 1;
    const raw = (DEFAULT_ANNUAL_LEAVE_DAYS * monthsRemaining) / 12;
    return Math.round(raw * 2) / 2;
  }

  private async assertAllTouchedPeriodsUnlocked(
    tenantId: string,
    branchId: string,
    startDateYmd: string,
    endDateYmd: string,
  ): Promise<void> {
    const periods = new Set<string>();
    let cursor = dayjs.utc(startDateYmd, 'YYYY-MM-DD').startOf('month');
    const lastMonth = dayjs.utc(endDateYmd, 'YYYY-MM-DD').startOf('month');

    while (!cursor.isAfter(lastMonth)) {
      periods.add(cursor.format('YYYY-MM'));
      cursor = cursor.add(1, 'month');
    }

    for (const period of periods) {
      await this.attendanceSummaryService.assertPeriodUnlocked(
        tenantId,
        branchId,
        period,
      );
    }
  }

  private enumerateDatesYmd(startYmd: string, endYmd: string): string[] {
    const dates: string[] = [];
    let cursor = dayjs.utc(startYmd, 'YYYY-MM-DD');
    const last = dayjs.utc(endYmd, 'YYYY-MM-DD');

    while (!cursor.isAfter(last)) {
      dates.push(cursor.format('YYYY-MM-DD'));
      cursor = cursor.add(1, 'day');
    }

    return dates;
  }

  private isDateInHolidays(ymd: string, holidays: Holiday[]): boolean {
    const targetMs = new Date(`${ymd}T00:00:00.000Z`).getTime();
    return holidays.some(
      (h) =>
        h.startDate.getTime() <= targetMs && h.endDate.getTime() >= targetMs,
    );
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

  private getLocalRangeBoundsUtc(
    startDateYmd: string,
    endDateYmd: string,
    tzName?: string,
  ): { rangeStartUtc: Date; rangeEndUtc: Date } {
    const tz = tzName || DEFAULT_TIMEZONE;
    const startLocal = dayjs.tz(`${startDateYmd} 00:00:00`, tz).startOf('day');
    const endLocal = dayjs.tz(`${endDateYmd} 23:59:59`, tz).endOf('day');
    return {
      rangeStartUtc: startLocal.utc().toDate(),
      rangeEndUtc: endLocal.utc().toDate(),
    };
  }

  private resolvePeriodBounds(period: string): {
    periodStart: Date;
    periodEnd: Date;
    periodStartYmd: string;
    periodEndYmd: string;
  } {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        `Kỳ lương (${period}) không đúng định dạng YYYY-MM.`,
      );
    }

    const [yStr, mStr] = period.split('-');
    const y = Number.parseInt(yStr!, 10);
    const m = Number.parseInt(mStr!, 10);
    const periodStart = new Date(Date.UTC(y, m - 1, 1));
    const periodEnd = new Date(Date.UTC(y, m, 0));

    return {
      periodStart,
      periodEnd,
      periodStartYmd: this.formatYmd(periodStart),
      periodEndYmd: this.formatYmd(periodEnd),
    };
  }

  private assertHalfDayStep(val: number, fieldName: string): void {
    const doubled = val * 2;
    if (Math.abs(doubled - Math.round(doubled)) > 1e-6) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        `Giá trị ${fieldName} (${val}) phải là bội số của 0.5 ngày.`,
      );
    }
  }

  private roundToTenth(val: number): number {
    return Number(val.toFixed(1));
  }

  private isOwner(actor: AuthenticatedUser): boolean {
    return actor.branchRoles.some((r) => r.role === BranchRole.owner);
  }

  private hasManagementOrAccountingRole(actor: AuthenticatedUser): boolean {
    return actor.branchRoles.some(
      (r) =>
        r.role === BranchRole.owner ||
        r.role === BranchRole.manager ||
        r.role === BranchRole.accountant,
    );
  }

  private canManageBranch(actor: AuthenticatedUser, branchId: string): boolean {
    const scope = this.employeeService.resolveAccessibleBranchIds(actor, [
      BranchRole.owner,
      BranchRole.manager,
    ]);
    return scope === 'ALL' || scope.includes(branchId);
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

  private toLeaveBalanceView(
    employee: Employee,
    year: number,
    row: EmployeeLeaveBalance | null,
  ): LeaveBalanceView {
    if (!row) {
      const defaultAccrued = this.computeDefaultAnnualAccrual(
        employee.employmentStartDate,
        year,
      );
      return {
        id: null,
        isPersisted: false,
        tenantId: employee.tenantId,
        branchId: employee.branchId,
        employeeId: employee.id,
        employeeCode: employee.employeeCode,
        fullName: employee.fullName,
        year,
        totalAccrued: defaultAccrued,
        usedDays: 0,
        pendingDays: 0,
        remainingDays: defaultAccrued,
        updatedAt: null,
      };
    }

    return {
      id: row.id,
      isPersisted: true,
      tenantId: row.tenantId,
      branchId: row.branchId,
      employeeId: row.employeeId,
      employeeCode: employee.employeeCode,
      fullName: employee.fullName,
      year: row.year,
      totalAccrued: Number(row.totalAccrued),
      usedDays: Number(row.usedDays),
      pendingDays: Number(row.pendingDays),
      remainingDays: Number(row.remainingDays),
      updatedAt: row.updatedAt,
    };
  }

  private toLeaveRequestView(
    row: LeaveRequest & {
      employee?: {
        id: string;
        employeeCode: string;
        fullName: string;
        departmentId: string | null;
      };
    },
  ): LeaveRequestView {
    return {
      id: row.id,
      tenantId: row.tenantId,
      branchId: row.branchId,
      employeeId: row.employeeId,
      category: row.category,
      startDate: this.formatYmd(row.startDate),
      endDate: this.formatYmd(row.endDate),
      durationDays: Number(row.durationDays),
      status: row.status,
      reason: row.reason,
      approvedBy: row.approvedBy,
      reviewNote: row.reviewNote,
      reviewedAt: row.reviewedAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      ...(row.employee ? { employee: row.employee } : {}),
    };
  }
}
