import { Injectable } from '@nestjs/common';
import {
  BranchRole,
  Prisma,
  ShiftStatus,
  type BranchSupportRequest,
  type EmployeeAvailability,
  type Shift,
  type ShiftSwapRequest,
  type ShiftTemplate,
} from '@prisma/client';
import dayjs from 'dayjs';
import timezone from 'dayjs/plugin/timezone.js';
import utc from 'dayjs/plugin/utc.js';
import {
  BusinessException,
  ErrorCode,
} from '../../common/constants/error-codes.constant.js';
import {
  DEFAULT_TIMEZONE,
  MIN_SHIFT_REST_HOURS,
} from '../../common/constants/system.constant.js';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator.js';
import type { PaginatedResult } from '../../common/dto/api-response.dto.js';
import { PaginationMetaDto } from '../../common/dto/pagination-meta.dto.js';
import {
  calculateDurationMinutes,
  doTimeWindowsOverlap,
  hasMinimumRestPeriod,
  nowUtc,
  resolveShiftWindowUtc,
} from '../../common/utils/date-time.util.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import { EmployeeService } from '../employee/employee.service.js';
import { NOTIFICATION_TYPES } from '../notification/dto/filter-notification.dto.js';
import { NotificationService } from '../notification/notification.service.js';
import { TenantService } from '../tenant/tenant.service.js';
import type {
  AutoScheduleDto,
  CreateManualShiftDto,
  FilterShiftCalendarDto,
  PublishShiftsDto,
} from './dto/auto-schedule.dto.js';
import type {
  CreateShiftTemplateDto,
  FilterShiftTemplateDto,
  UpdateShiftTemplateDto,
} from './dto/create-shift-template.dto.js';
import type {
  CreateSupportRequestDto,
  FilterSupportRequestDto,
  ResolveSupportRequestDto,
} from './dto/create-support-request.dto.js';
import type {
  CreateSwapRequestDto,
  FilterSwapRequestDto,
  PeerRespondSwapDto,
  ReviewSwapRequestDto,
} from './dto/create-swap-request.dto.js';
import type {
  AvailabilitySlotInputDto,
  FilterAvailabilityDto,
  RegisterAvailabilityDto,
} from './dto/register-availability.dto.js';

dayjs.extend(utc);
dayjs.extend(timezone);

export interface ShiftTemplateView {
  id: string;
  tenantId: string;
  branchId: string;
  name: string;
  code: string;
  startTime: string;
  endTime: string;
  isOvernight: boolean;
  breakDurationMinutes: number;
  allowLateMinutes: number;
  allowEarlyLeaveMinutes: number;
  minEmployees: number;
  maxEmployees: number | null;
  createdAt: Date;
}

export interface AvailabilityView {
  id: string;
  branchId: string;
  employeeId: string;
  date: string;
  startTime: string;
  endTime: string;
  isAvailable: boolean;
  note: string | null;
  createdAt: Date;
}

export interface ShiftCalendarItemView {
  id: string;
  branchId: string;
  homeBranchId: string;
  employee: {
    id: string;
    employeeCode: string;
    fullName: string;
  };
  shiftTemplate: {
    id: string;
    code: string;
    name: string;
    isOvernight: boolean;
    breakDurationMinutes: number;
    allowLateMinutes: number;
    allowEarlyLeaveMinutes: number;
  } | null;
  startTime: Date;
  endTime: Date;
  status: ShiftStatus;
  confirmedBy: string | null;
}

export interface AutoScheduleProposedShift {
  workDate: string;
  shiftTemplateId: string;
  shiftTemplateCode: string;
  shiftTemplateName: string;
  employeeId: string;
  employeeCode: string;
  fullName: string;
  startTime: Date;
  endTime: Date;
  matchedAvailability: boolean;
}

export interface AutoScheduleUnfilledSlot {
  workDate: string;
  shiftTemplateId: string;
  shiftTemplateCode: string;
  requiredCount: number;
  assignedCount: number;
  missingCount: number;
}

export interface AutoScheduleResult {
  dryRun: boolean;
  createdCount: number;
  proposedShifts: AutoScheduleProposedShift[];
  unfilledSlots: AutoScheduleUnfilledSlot[];
  employeeHoursSummary: Array<{
    employeeId: string;
    employeeCode: string;
    fullName: string;
    totalScheduledHours: number;
  }>;
}

const MAX_SHIFT_DURATION_MINUTES = 16 * 60;
const REST_WINDOW_MS = MIN_SHIFT_REST_HOURS * 3600_000;

@Injectable()
export class ShiftService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantService: TenantService,
    private readonly employeeService: EmployeeService,
    private readonly notificationService: NotificationService,
  ) {}

  // ───────────────────────── S1: Khung Ca Mẫu (Shift Templates) ─────────────────────────

  async listShiftTemplates(
    tenantId: string,
    query: FilterShiftTemplateDto,
  ): Promise<PaginatedResult<ShiftTemplateView>> {
    const search = query.search?.trim();
    const where: Prisma.ShiftTemplateWhereInput = {
      tenantId,
      deletedAt: null,
      ...(query.branchId ? { branchId: query.branchId } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { code: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.shiftTemplate.count({ where }),
      this.prisma.shiftTemplate.findMany({
        where,
        orderBy: [{ startTime: 'asc' }, { createdAt: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
    ]);

    return {
      items: rows.map((r) => this.toTemplateView(r)),
      meta: PaginationMetaDto.create(total, query.page, query.limit),
    };
  }

  async createShiftTemplate(
    tenantId: string,
    actor: AuthenticatedUser,
    dto: CreateShiftTemplateDto,
  ): Promise<ShiftTemplateView> {
    this.employeeService.assertEmployeeInBranchScope(actor, dto.branchId, [
      BranchRole.owner,
      BranchRole.manager,
    ]);
    await this.tenantService.getActiveBranchOrThrow(tenantId, dto.branchId);

    const startMin = this.hmToMinutes(dto.startTime);
    const endMin = this.hmToMinutes(dto.endTime);
    const isOvernight = dto.isOvernight ?? endMin <= startMin;
    const breakMinutes = dto.breakDurationMinutes ?? 0;
    const minEmp = dto.minEmployees ?? 1;
    const maxEmp = dto.maxEmployees ?? null;

    this.validateTemplateTimingsAndCapacity({
      startMin,
      endMin,
      isOvernight,
      breakMinutes,
      minEmployees: minEmp,
      maxEmployees: maxEmp,
    });

    const duplicate = await this.prisma.shiftTemplate.findFirst({
      where: { branchId: dto.branchId, code: dto.code },
      select: { id: true, deletedAt: true },
    });
    if (duplicate) {
      throw new BusinessException(
        ErrorCode.ERR_CONFLICT,
        duplicate.deletedAt
          ? 'Mã khung ca thuộc về một khung ca đã xóa trước đó, vui lòng chọn mã khác.'
          : 'Mã khung ca đã tồn tại trong chi nhánh này.',
      );
    }

    const created = await this.prisma.shiftTemplate.create({
      data: {
        tenantId,
        branchId: dto.branchId,
        name: dto.name,
        code: dto.code,
        startTime: this.hmToDbTime(dto.startTime),
        endTime: this.hmToDbTime(dto.endTime),
        isOvernight,
        breakDurationMinutes: breakMinutes,
        allowLateMinutes: dto.allowLateMinutes ?? 0,
        allowEarlyLeaveMinutes: dto.allowEarlyLeaveMinutes ?? 0,
        minEmployees: minEmp,
        maxEmployees: maxEmp,
      },
    });

    return this.toTemplateView(created);
  }

  async updateShiftTemplate(
    tenantId: string,
    actor: AuthenticatedUser,
    templateId: string,
    dto: UpdateShiftTemplateDto,
  ): Promise<ShiftTemplateView> {
    const existing = await this.prisma.shiftTemplate.findFirst({
      where: { id: templateId, tenantId, deletedAt: null },
    });
    if (!existing) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy khung ca mẫu.',
      );
    }

    this.employeeService.assertEmployeeInBranchScope(actor, existing.branchId, [
      BranchRole.owner,
      BranchRole.manager,
    ]);

    if (dto.code !== undefined && dto.code !== existing.code) {
      const conflict = await this.prisma.shiftTemplate.findFirst({
        where: {
          branchId: existing.branchId,
          code: dto.code,
          id: { not: existing.id },
        },
        select: { id: true },
      });
      if (conflict) {
        throw new BusinessException(
          ErrorCode.ERR_CONFLICT,
          'Mã khung ca đã tồn tại trong chi nhánh này.',
        );
      }
    }

    const startHm = dto.startTime ?? this.dbTimeToHm(existing.startTime);
    const endHm = dto.endTime ?? this.dbTimeToHm(existing.endTime);
    const startMin = this.hmToMinutes(startHm);
    const endMin = this.hmToMinutes(endHm);
    const isOvernight =
      dto.isOvernight ??
      (dto.startTime !== undefined || dto.endTime !== undefined
        ? endMin <= startMin
        : existing.isOvernight);
    const breakMinutes =
      dto.breakDurationMinutes ?? existing.breakDurationMinutes;
    const minEmp = dto.minEmployees ?? existing.minEmployees;
    const maxEmp =
      dto.maxEmployees !== undefined ? dto.maxEmployees : existing.maxEmployees;

    this.validateTemplateTimingsAndCapacity({
      startMin,
      endMin,
      isOvernight,
      breakMinutes,
      minEmployees: minEmp,
      maxEmployees: maxEmp,
    });

    const updated = await this.prisma.shiftTemplate.update({
      where: { id: existing.id },
      data: {
        name: dto.name,
        code: dto.code,
        startTime: dto.startTime ? this.hmToDbTime(dto.startTime) : undefined,
        endTime: dto.endTime ? this.hmToDbTime(dto.endTime) : undefined,
        isOvernight,
        breakDurationMinutes: dto.breakDurationMinutes,
        allowLateMinutes: dto.allowLateMinutes,
        allowEarlyLeaveMinutes: dto.allowEarlyLeaveMinutes,
        minEmployees: dto.minEmployees,
        maxEmployees: dto.maxEmployees,
      },
    });

    return this.toTemplateView(updated);
  }

  async deleteShiftTemplate(
    tenantId: string,
    actor: AuthenticatedUser,
    templateId: string,
  ): Promise<null> {
    const existing = await this.prisma.shiftTemplate.findFirst({
      where: { id: templateId, tenantId, deletedAt: null },
    });
    if (!existing) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy khung ca mẫu.',
      );
    }

    this.employeeService.assertEmployeeInBranchScope(actor, existing.branchId, [
      BranchRole.owner,
      BranchRole.manager,
    ]);

    await this.prisma.shiftTemplate.update({
      where: { id: existing.id },
      data: { deletedAt: nowUtc() },
    });

    return null;
  }

  // ───────────────────────── S2: Lịch rảnh Nhân viên & Cut-off Gate ─────────────────────────

  async registerAvailability(
    tenantId: string,
    actor: AuthenticatedUser,
    dto: RegisterAvailabilityDto,
  ): Promise<AvailabilityView[]> {
    const isManagerOrOwner = this.isOwnerOrBranchManager(actor);
    const targetEmployeeId = dto.employeeId ?? actor.employeeId;

    if (!targetEmployeeId) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Tài khoản này chưa liên kết hồ sơ nhân sự, vui lòng chỉ định employeeId.',
      );
    }

    if (!isManagerOrOwner && targetEmployeeId !== actor.employeeId) {
      throw new BusinessException(
        ErrorCode.ERR_FORBIDDEN_ROLE,
        'Nhân viên chỉ được phép đăng ký lịch rảnh của chính mình.',
      );
    }

    const employee = await this.employeeService.getActiveEmployeeOrThrow(
      tenantId,
      targetEmployeeId,
    );

    if (isManagerOrOwner && targetEmployeeId !== actor.employeeId) {
      this.employeeService.assertEmployeeInBranchScope(
        actor,
        employee.branchId,
        [BranchRole.owner, BranchRole.manager],
      );
    }

    const branch = await this.tenantService.getActiveBranchOrThrow(
      tenantId,
      employee.branchId,
    );

    const rawSlots: AvailabilitySlotInputDto[] = dto.slots
      ? dto.slots
      : [
          {
            date: dto.date!,
            startTime: dto.startTime!,
            endTime: dto.endTime!,
            isAvailable: dto.isAvailable,
            note: dto.note,
          },
        ];

    const distinctDates = new Set<string>();
    for (const slot of rawSlots) {
      this.parseYmdOrThrow(slot.date, 'date');
      if (this.hmToMinutes(slot.endTime) <= this.hmToMinutes(slot.startTime)) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          `Khung giờ đăng ký ngày ${slot.date} phải có endTime lớn hơn startTime.`,
        );
      }

      if (!isManagerOrOwner) {
        this.assertBeforeAvailabilityCutoff(slot.date, branch);
      }
      distinctDates.add(slot.date);
    }

    const dateObjs = [...distinctDates].map((d) => this.parseYmdOrThrow(d, 'date'));

    const createdRows = await this.prisma.$transaction(async (tx) => {
      await tx.employeeAvailability.deleteMany({
        where: {
          tenantId,
          employeeId: employee.id,
          date: { in: dateObjs },
        },
      });

      const inserted: EmployeeAvailability[] = [];
      for (const slot of rawSlots) {
        const row = await tx.employeeAvailability.create({
          data: {
            tenantId,
            branchId: employee.branchId,
            employeeId: employee.id,
            date: this.parseYmdOrThrow(slot.date, 'date'),
            startTime: this.hmToDbTime(slot.startTime),
            endTime: this.hmToDbTime(slot.endTime),
            isAvailable: slot.isAvailable ?? true,
            note: slot.note ?? null,
          },
        });
        inserted.push(row);
      }
      return inserted;
    });

    return createdRows.map((r) => this.toAvailabilityView(r));
  }

  async listAvailabilities(
    tenantId: string,
    actor: AuthenticatedUser,
    query: FilterAvailabilityDto,
  ): Promise<AvailabilityView[]> {
    const start = this.parseYmdOrThrow(query.startDate, 'startDate');
    const end = this.parseYmdOrThrow(query.endDate, 'endDate');
    this.assertValidDateSpan(start, end, 62);

    const isManagerOrOwner = this.isOwnerOrBranchManager(actor);
    let employeeIdFilter = query.employeeId;
    let branchFilter: Prisma.EmployeeAvailabilityWhereInput['branchId'];

    if (!isManagerOrOwner) {
      if (!actor.employeeId) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Bạn không có quyền tra cứu lịch rảnh.',
        );
      }
      employeeIdFilter = actor.employeeId;
    } else {
      const scope = this.employeeService.resolveAccessibleBranchIds(actor, [
        BranchRole.owner,
        BranchRole.manager,
      ]);
      if (scope !== 'ALL') {
        if (query.branchId && !scope.includes(query.branchId)) {
          throw new BusinessException(
            ErrorCode.ERR_FORBIDDEN_ROLE,
            'Bạn không có quyền xem lịch rảnh của chi nhánh này.',
          );
        }
        branchFilter = query.branchId ? query.branchId : { in: scope };
      } else if (query.branchId) {
        branchFilter = query.branchId;
      }
    }

    const rows = await this.prisma.employeeAvailability.findMany({
      where: {
        tenantId,
        ...(branchFilter ? { branchId: branchFilter } : {}),
        ...(employeeIdFilter ? { employeeId: employeeIdFilter } : {}),
        date: { gte: start, lte: end },
      },
      orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
    });

    return rows.map((r) => this.toAvailabilityView(r));
  }

  async deleteAvailability(
    tenantId: string,
    actor: AuthenticatedUser,
    availabilityId: string,
  ): Promise<null> {
    const existing = await this.prisma.employeeAvailability.findFirst({
      where: { id: availabilityId, tenantId },
    });
    if (!existing) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy bản ghi lịch rảnh.',
      );
    }

    const isManagerOrOwner = this.isOwnerOrBranchManager(actor);
    if (!isManagerOrOwner) {
      if (existing.employeeId !== actor.employeeId) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Bạn chỉ được phép xóa lịch rảnh của chính mình.',
        );
      }
      const branch = await this.tenantService.getActiveBranchOrThrow(
        tenantId,
        existing.branchId,
      );
      this.assertBeforeAvailabilityCutoff(
        this.formatYmd(existing.date),
        branch,
      );
    } else {
      this.employeeService.assertEmployeeInBranchScope(
        actor,
        existing.branchId,
        [BranchRole.owner, BranchRole.manager],
      );
    }

    await this.prisma.employeeAvailability.delete({
      where: { id: existing.id },
    });
    return null;
  }

  // ───────────────────────── S3: Xem Ma trận Lịch Ca (Calendar) ─────────────────────────

  async getShiftCalendar(
    tenantId: string,
    actor: AuthenticatedUser,
    query: FilterShiftCalendarDto,
  ): Promise<ShiftCalendarItemView[]> {
    const start = this.parseYmdOrThrow(query.startDate, 'startDate');
    const end = this.parseYmdOrThrow(query.endDate, 'endDate');
    this.assertValidDateSpan(start, end, 62);

    // Mở rộng biên UTC +-1 ngày để bao phủ mọi múi giờ chi nhánh từ startDate..endDate
    const utcFrom = new Date(start.getTime() - 14 * 3600_000);
    const utcTo = new Date(end.getTime() + 38 * 3600_000);

    const privilegedScope = this.employeeService.resolveAccessibleBranchIds(
      actor,
      [BranchRole.owner, BranchRole.manager, BranchRole.accountant],
    );
    const isStaffOnly =
      privilegedScope !== 'ALL' && privilegedScope.length === 0;

    let branchCondition: Prisma.ShiftWhereInput['branchId'];
    if (isStaffOnly) {
      const staffBranches = actor.branchRoles
        .map((r) => r.branchId)
        .filter((id): id is string => id !== null);
      branchCondition = query.branchId
        ? query.branchId
        : staffBranches.length > 0
          ? { in: staffBranches }
          : undefined;
    } else if (privilegedScope === 'ALL') {
      branchCondition = query.branchId;
    } else {
      if (query.branchId && !privilegedScope.includes(query.branchId)) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Bạn không có quyền xem lịch phân ca của chi nhánh này.',
        );
      }
      branchCondition = query.branchId
        ? query.branchId
        : { in: privilegedScope };
    }

    const statusCondition: Prisma.ShiftWhereInput['status'] = isStaffOnly
      ? {
          in: [
            ShiftStatus.published,
            ShiftStatus.confirmed,
            ShiftStatus.completed,
          ],
        }
      : query.status;

    const rows = await this.prisma.shift.findMany({
      where: {
        tenantId,
        ...(branchCondition ? { branchId: branchCondition } : {}),
        ...(query.employeeId ? { employeeId: query.employeeId } : {}),
        ...(statusCondition ? { status: statusCondition } : {}),
        startTime: { gte: utcFrom, lte: utcTo },
      },
      orderBy: [{ startTime: 'asc' }, { createdAt: 'asc' }],
      include: {
        employee: { select: { id: true, employeeCode: true, fullName: true } },
        shiftTemplate: {
          select: {
            id: true,
            code: true,
            name: true,
            isOvernight: true,
            breakDurationMinutes: true,
            allowLateMinutes: true,
            allowEarlyLeaveMinutes: true,
          },
        },
      },
    });

    return rows.map((r) => ({
      id: r.id,
      branchId: r.branchId,
      homeBranchId: r.homeBranchId,
      employee: r.employee,
      shiftTemplate: r.shiftTemplate,
      startTime: r.startTime,
      endTime: r.endTime,
      status: r.status,
      confirmedBy: r.confirmedBy,
    }));
  }

  // ───────────────────────── S4: Xếp Ca Thủ Công + 4 Hard Constraints ─────────────────────────

  async createManualShift(
    tenantId: string,
    actor: AuthenticatedUser,
    dto: CreateManualShiftDto,
  ): Promise<ShiftCalendarItemView> {
    this.employeeService.assertEmployeeInBranchScope(actor, dto.branchId, [
      BranchRole.owner,
      BranchRole.manager,
    ]);

    const branch = await this.tenantService.getActiveBranchOrThrow(
      tenantId,
      dto.branchId,
    );
    this.parseYmdOrThrow(dto.workDate, 'workDate');

    let template: ShiftTemplate | null = null;
    let startHm: string;
    let endHm: string;
    let isOvernight: boolean;

    if (dto.shiftTemplateId) {
      template = await this.prisma.shiftTemplate.findFirst({
        where: {
          id: dto.shiftTemplateId,
          tenantId,
          branchId: dto.branchId,
          deletedAt: null,
        },
      });
      if (!template) {
        throw new BusinessException(
          ErrorCode.ERR_NOT_FOUND,
          'Không tìm thấy khung ca mẫu tại chi nhánh này.',
        );
      }
      startHm = this.dbTimeToHm(template.startTime);
      endHm = this.dbTimeToHm(template.endTime);
      isOvernight = template.isOvernight;
    } else {
      startHm = dto.customStartTime!;
      endHm = dto.customEndTime!;
      isOvernight =
        dto.isOvernight ??
        this.hmToMinutes(endHm) <= this.hmToMinutes(startHm);
    }

    const { startUtc, endUtc } = resolveShiftWindowUtc({
      workDateYmd: dto.workDate,
      startTimeHm: startHm,
      endTimeHm: endHm,
      isOvernight,
      timezone: branch.timezone,
    });

    const durationMin = calculateDurationMinutes(startUtc, endUtc);
    if (durationMin <= 0 || durationMin > MAX_SHIFT_DURATION_MINUTES) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Thời lượng ca làm việc phải lớn hơn 0 và không vượt quá 16 giờ.',
      );
    }

    const slotLockKey = `shift-slot:${dto.branchId}:${template?.id ?? 'custom'}:${startUtc.toISOString()}`;
    const empLockKey = `shift-emp:${dto.employeeId}`;

    const createdId = await this.withMultiAdvisoryLocks(
      [slotLockKey, empLockKey],
      async (tx) => {
        const employee = await this.assertActiveEmployeeInTx(
          tx,
          tenantId,
          dto.employeeId,
        );

        await this.assertEmployeeHardConstraintsInTx(tx, {
          tenantId,
          employeeId: employee.id,
          newStartUtc: startUtc,
          newEndUtc: endUtc,
        });

        if (template && template.maxEmployees !== null) {
          const currentCount = await tx.shift.count({
            where: {
              tenantId,
              branchId: dto.branchId,
              shiftTemplateId: template.id,
              startTime: startUtc,
              status: { not: ShiftStatus.cancelled },
            },
          });

          if (currentCount >= template.maxEmployees) {
            throw new BusinessException(
              ErrorCode.ERR_SHIFT_MAX_CAPACITY,
              `Ca "${template.name}" ngày ${dto.workDate} đã đủ số lượng tối đa (${template.maxEmployees} nhân sự).`,
            );
          }
        }

        const created = await tx.shift.create({
          data: {
            tenantId,
            branchId: dto.branchId,
            homeBranchId: employee.branchId,
            employeeId: employee.id,
            shiftTemplateId: template?.id ?? null,
            startTime: startUtc,
            endTime: endUtc,
            status: dto.status ?? ShiftStatus.draft,
          },
        });

        return created.id;
      },
    );

    return this.getShiftViewById(tenantId, createdId);
  }

  // ───────────────────────── S5: Thuật toán Xếp Ca Tự Động (Auto-Scheduler) ─────────────────────────

  async autoGenerateSchedule(
    tenantId: string,
    actor: AuthenticatedUser,
    dto: AutoScheduleDto,
  ): Promise<AutoScheduleResult> {
    this.employeeService.assertEmployeeInBranchScope(actor, dto.branchId, [
      BranchRole.owner,
      BranchRole.manager,
    ]);

    const branch = await this.tenantService.getActiveBranchOrThrow(
      tenantId,
      dto.branchId,
    );
    const start = this.parseYmdOrThrow(dto.startDate, 'startDate');
    const end = this.parseYmdOrThrow(dto.endDate, 'endDate');
    this.assertValidDateSpan(start, end, 31);

    const templates = await this.prisma.shiftTemplate.findMany({
      where: {
        tenantId,
        branchId: dto.branchId,
        deletedAt: null,
        ...(dto.shiftTemplateIds && dto.shiftTemplateIds.length > 0
          ? { id: { in: dto.shiftTemplateIds } }
          : {}),
      },
      orderBy: { startTime: 'asc' },
    });

    if (templates.length === 0) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Chi nhánh chưa có khung ca mẫu nào đang hoạt động để xếp ca tự động.',
      );
    }

    const employees = await this.employeeService.listActiveEmployeesByBranch(
      tenantId,
      dto.branchId,
    );

    if (employees.length === 0) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Chi nhánh chưa có nhân sự đang hoạt động để xếp ca.',
      );
    }

    const weeklyOffDays = Array.isArray(branch.weeklyOffDays)
      ? branch.weeklyOffDays.filter(
          (d): d is number => typeof d === 'number' && d >= 0 && d <= 6,
        )
      : [];

    const utcLookback = new Date(start.getTime() - 36 * 3600_000);
    const utcLookahead = new Date(end.getTime() + 60 * 3600_000);

    const [existingShifts, availabilities] = await Promise.all([
      this.prisma.shift.findMany({
        where: {
          tenantId,
          OR: [
            { branchId: dto.branchId },
            { employeeId: { in: employees.map((e) => e.id) } },
          ],
          status: { not: ShiftStatus.cancelled },
          startTime: { gte: utcLookback, lte: utcLookahead },
        },
      }),
      this.prisma.employeeAvailability.findMany({
        where: {
          tenantId,
          employeeId: { in: employees.map((e) => e.id) },
          date: { gte: start, lte: end },
        },
      }),
    ]);

    const empWindows = new Map<string, Array<{ start: Date; end: Date }>>();
    const empScheduledMinutes = new Map<string, number>();

    for (const emp of employees) {
      empWindows.set(emp.id, []);
      empScheduledMinutes.set(emp.id, 0);
    }

    for (const s of existingShifts) {
      const list = empWindows.get(s.employeeId);
      if (list) {
        list.push({ start: s.startTime, end: s.endTime });
        if (s.startTime >= start && s.startTime <= utcLookahead) {
          empScheduledMinutes.set(
            s.employeeId,
            (empScheduledMinutes.get(s.employeeId) ?? 0) +
              calculateDurationMinutes(s.startTime, s.endTime),
          );
        }
      }
    }

    const proposedShifts: AutoScheduleProposedShift[] = [];
    const unfilledSlots: AutoScheduleUnfilledSlot[] = [];

    const totalDays = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;

    for (let d = 0; d < totalDays; d++) {
      const dayUtc = new Date(start.getTime() + d * 86_400_000);
      const workDateYmd = this.formatYmd(dayUtc);
      const dayOfWeek = dayjs
        .tz(workDateYmd, 'YYYY-MM-DD', branch.timezone || DEFAULT_TIMEZONE)
        .day();

      if (weeklyOffDays.includes(dayOfWeek)) {
        continue;
      }

      for (const tpl of templates) {
        const tplStartHm = this.dbTimeToHm(tpl.startTime);
        const tplEndHm = this.dbTimeToHm(tpl.endTime);
        const { startUtc, endUtc } = resolveShiftWindowUtc({
          workDateYmd,
          startTimeHm: tplStartHm,
          endTimeHm: tplEndHm,
          isOvernight: tpl.isOvernight,
          timezone: branch.timezone,
        });

        const alreadyAssignedCount = existingShifts.filter(
          (s) =>
            s.branchId === dto.branchId &&
            s.shiftTemplateId === tpl.id &&
            s.startTime.getTime() === startUtc.getTime(),
        ).length;

        const targetTotal =
          tpl.maxEmployees !== null
            ? Math.min(tpl.minEmployees, tpl.maxEmployees)
            : tpl.minEmployees;
        const needed = Math.max(0, targetTotal - alreadyAssignedCount);

        if (needed === 0) {
          continue;
        }

        const tplStartMin = this.hmToMinutes(tplStartHm);
        const tplEndMin = tpl.isOvernight
          ? 24 * 60
          : this.hmToMinutes(tplEndHm);
        const shiftDurationMin = calculateDurationMinutes(startUtc, endUtc);

        const candidates: Array<{
          emp: (typeof employees)[number];
          matchedAvailability: boolean;
          scheduledMinutes: number;
        }> = [];

        for (const emp of employees) {
          const windows = empWindows.get(emp.id) ?? [];
          const violatesHardConstraint = windows.some(
            (w) =>
              doTimeWindowsOverlap(startUtc, endUtc, w.start, w.end) ||
              !hasMinimumRestPeriod(
                startUtc,
                endUtc,
                w.start,
                w.end,
                MIN_SHIFT_REST_HOURS,
              ),
          );

          if (violatesHardConstraint) {
            continue;
          }

          const dayAvails = availabilities.filter(
            (a) =>
              a.employeeId === emp.id &&
              this.formatYmd(a.date) === workDateYmd,
          );

          // Bỏ qua nhân viên báo BẬN (isAvailable = false) trùng giờ ca
          const hasBusyConflict = dayAvails.some((a) => {
            if (a.isAvailable) return false;
            const aStart = this.hmToMinutes(this.dbTimeToHm(a.startTime));
            const aEnd = this.hmToMinutes(this.dbTimeToHm(a.endTime));
            return tplStartMin < aEnd && aStart < tplEndMin;
          });

          if (hasBusyConflict) {
            continue;
          }

          const matchedAvailability = dayAvails.some((a) => {
            if (!a.isAvailable) return false;
            const aStart = this.hmToMinutes(this.dbTimeToHm(a.startTime));
            const aEnd = this.hmToMinutes(this.dbTimeToHm(a.endTime));
            return aStart <= tplStartMin && aEnd >= tplEndMin;
          });

          candidates.push({
            emp,
            matchedAvailability,
            scheduledMinutes: empScheduledMinutes.get(emp.id) ?? 0,
          });
        }

        // Sắp xếp: 1) Đã đăng ký lịch rảnh -> 2) Ít giờ làm nhất (Round-Robin Fairness) -> 3) Mã NV
        candidates.sort((a, b) => {
          if (a.matchedAvailability !== b.matchedAvailability) {
            return a.matchedAvailability ? -1 : 1;
          }
          if (a.scheduledMinutes !== b.scheduledMinutes) {
            return a.scheduledMinutes - b.scheduledMinutes;
          }
          return a.emp.employeeCode.localeCompare(b.emp.employeeCode);
        });

        const selected = candidates.slice(0, needed);
        for (const item of selected) {
          proposedShifts.push({
            workDate: workDateYmd,
            shiftTemplateId: tpl.id,
            shiftTemplateCode: tpl.code,
            shiftTemplateName: tpl.name,
            employeeId: item.emp.id,
            employeeCode: item.emp.employeeCode,
            fullName: item.emp.fullName,
            startTime: startUtc,
            endTime: endUtc,
            matchedAvailability: item.matchedAvailability,
          });

          empWindows.get(item.emp.id)!.push({ start: startUtc, end: endUtc });
          empScheduledMinutes.set(
            item.emp.id,
            (empScheduledMinutes.get(item.emp.id) ?? 0) + shiftDurationMin,
          );
        }

        if (selected.length < needed) {
          unfilledSlots.push({
            workDate: workDateYmd,
            shiftTemplateId: tpl.id,
            shiftTemplateCode: tpl.code,
            requiredCount: targetTotal,
            assignedCount: alreadyAssignedCount + selected.length,
            missingCount: needed - selected.length,
          });
        }
      }
    }

    const dryRun = dto.dryRun ?? false;

    if (!dryRun && proposedShifts.length > 0) {
      const lockKeys = [
        `auto-schedule:${dto.branchId}`,
        ...proposedShifts.map((p) => `shift-emp:${p.employeeId}`),
      ];

      await this.withMultiAdvisoryLocks(lockKeys, async (tx) => {
        for (const p of proposedShifts) {
          await this.assertEmployeeHardConstraintsInTx(tx, {
            tenantId,
            employeeId: p.employeeId,
            newStartUtc: p.startTime,
            newEndUtc: p.endTime,
          });

          await tx.shift.create({
            data: {
              tenantId,
              branchId: dto.branchId,
              homeBranchId: dto.branchId,
              employeeId: p.employeeId,
              shiftTemplateId: p.shiftTemplateId,
              startTime: p.startTime,
              endTime: p.endTime,
              status: ShiftStatus.draft,
            },
          });
        }
      });
    }

    const employeeHoursSummary = employees.map((e) => ({
      employeeId: e.id,
      employeeCode: e.employeeCode,
      fullName: e.fullName,
      totalScheduledHours: Number(
        ((empScheduledMinutes.get(e.id) ?? 0) / 60).toFixed(2),
      ),
    }));

    return {
      dryRun,
      createdCount: dryRun ? 0 : proposedShifts.length,
      proposedShifts,
      unfilledSlots,
      employeeHoursSummary,
    };
  }

  // ───────────────────────── S6: Công bố, Xác nhận & Hủy Ca ─────────────────────────

  async publishShifts(
    tenantId: string,
    actor: AuthenticatedUser,
    dto: PublishShiftsDto,
  ): Promise<{ publishedCount: number }> {
    this.employeeService.assertEmployeeInBranchScope(actor, dto.branchId, [
      BranchRole.owner,
      BranchRole.manager,
    ]);

    const branch = await this.tenantService.getActiveBranchOrThrow(
      tenantId,
      dto.branchId,
    );
    const start = this.parseYmdOrThrow(dto.startDate, 'startDate');
    const end = this.parseYmdOrThrow(dto.endDate, 'endDate');
    this.assertValidDateSpan(start, end, 62);

    const tz = branch.timezone || DEFAULT_TIMEZONE;
    const rangeStartUtc = dayjs
      .tz(`${dto.startDate} 00:00`, 'YYYY-MM-DD HH:mm', tz)
      .utc()
      .toDate();
    const rangeEndUtc = dayjs
      .tz(`${dto.endDate} 23:59`, 'YYYY-MM-DD HH:mm', tz)
      .add(59, 'second')
      .utc()
      .toDate();

    const draftShifts = await this.prisma.shift.findMany({
      where: {
        tenantId,
        branchId: dto.branchId,
        status: ShiftStatus.draft,
        startTime: { gte: rangeStartUtc, lte: rangeEndUtc },
      },
      select: { employeeId: true },
    });

    const updated = await this.prisma.shift.updateMany({
      where: {
        tenantId,
        branchId: dto.branchId,
        status: ShiftStatus.draft,
        startTime: { gte: rangeStartUtc, lte: rangeEndUtc },
      },
      data: {
        status: ShiftStatus.published,
      },
    });

    if (updated.count > 0 && draftShifts.length > 0) {
      await this.notificationService.notifyEmployees({
        tenantId,
        employeeIds: draftShifts.map((s) => s.employeeId),
        excludeUserId: actor.userId,
        type: NOTIFICATION_TYPES.SHIFT_PUBLISHED,
        title: 'Lịch ca làm việc mới đã được công bố',
        body: `Chi nhánh ${branch.name} vừa công bố lịch ca từ ${dto.startDate} đến ${dto.endDate}. Vui lòng kiểm tra và bấm xác nhận ca.`,
        relatedEntityId: branch.id,
      });
    }

    return { publishedCount: updated.count };
  }

  async confirmShift(
    tenantId: string,
    actor: AuthenticatedUser,
    shiftId: string,
  ): Promise<ShiftCalendarItemView> {
    const shift = await this.prisma.shift.findFirst({
      where: { id: shiftId, tenantId },
    });
    if (!shift) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy ca làm việc.',
      );
    }

    if (shift.employeeId !== actor.employeeId) {
      throw new BusinessException(
        ErrorCode.ERR_FORBIDDEN_ROLE,
        'Chỉ nhân sự được phân công vào ca này mới có thể bấm xác nhận.',
      );
    }

    if (shift.status === ShiftStatus.confirmed) {
      return this.getShiftViewById(tenantId, shift.id);
    }

    if (shift.status !== ShiftStatus.published) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        `Không thể xác nhận ca đang ở trạng thái "${shift.status}".`,
      );
    }

    await this.prisma.shift.update({
      where: { id: shift.id },
      data: {
        status: ShiftStatus.confirmed,
        confirmedBy: actor.userId,
      },
    });

    return this.getShiftViewById(tenantId, shift.id);
  }

  async cancelShift(
    tenantId: string,
    actor: AuthenticatedUser,
    shiftId: string,
  ): Promise<ShiftCalendarItemView> {
    const shift = await this.prisma.shift.findFirst({
      where: { id: shiftId, tenantId },
    });
    if (!shift) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy ca làm việc.',
      );
    }

    this.employeeService.assertEmployeeInBranchScope(actor, shift.branchId, [
      BranchRole.owner,
      BranchRole.manager,
    ]);

    if (shift.status === ShiftStatus.completed) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Không thể hủy ca làm việc đã hoàn tất chốt công.',
      );
    }

    const now = nowUtc();
    await this.prisma.$transaction([
      this.prisma.shift.update({
        where: { id: shift.id },
        data: { status: ShiftStatus.cancelled },
      }),
      this.prisma.shiftSwapRequest.updateMany({
        where: {
          tenantId,
          OR: [
            { requestorShiftId: shift.id },
            { targetShiftId: shift.id },
          ],
          status: { in: ['pending', 'peer_approved'] },
        },
        data: {
          status: 'cancelled',
          resolvedAt: now,
        },
      }),
    ]);

    return this.getShiftViewById(tenantId, shift.id);
  }

  // ───────────────────────── S7: Đổi Ca / Nhường Ca 3 Bước ─────────────────────────

  async listSwapRequests(
    tenantId: string,
    actor: AuthenticatedUser,
    query: FilterSwapRequestDto,
  ): Promise<PaginatedResult<ShiftSwapRequest>> {
    const isManagerOrOwner = this.isOwnerOrBranchManager(actor);
    let where: Prisma.ShiftSwapRequestWhereInput = {
      tenantId,
      ...(query.status ? { status: query.status } : {}),
    };

    if (!isManagerOrOwner) {
      if (!actor.employeeId) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Bạn không có quyền xem danh sách yêu cầu đổi ca.',
        );
      }
      where = {
        ...where,
        OR: [
          { requestorId: actor.employeeId },
          { targetEmployeeId: actor.employeeId },
        ],
      };
    } else {
      const scope = this.employeeService.resolveAccessibleBranchIds(actor, [
        BranchRole.owner,
        BranchRole.manager,
      ]);
      if (scope !== 'ALL') {
        if (query.branchId && !scope.includes(query.branchId)) {
          throw new BusinessException(
            ErrorCode.ERR_FORBIDDEN_ROLE,
            'Bạn không có quyền xem yêu cầu đổi ca của chi nhánh này.',
          );
        }
        where.branchId = query.branchId ? query.branchId : { in: scope };
      } else if (query.branchId) {
        where.branchId = query.branchId;
      }
    }

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.shiftSwapRequest.count({ where }),
      this.prisma.shiftSwapRequest.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: {
          requestor: { select: { id: true, employeeCode: true, fullName: true } },
          targetEmployee: { select: { id: true, employeeCode: true, fullName: true } },
          requestorShift: true,
          targetShift: true,
        },
      }),
    ]);

    return {
      items: rows,
      meta: PaginationMetaDto.create(total, query.page, query.limit),
    };
  }

  async createSwapRequest(
    tenantId: string,
    actor: AuthenticatedUser,
    dto: CreateSwapRequestDto,
  ): Promise<ShiftSwapRequest> {
    if (!actor.employeeId) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Tài khoản của bạn chưa gắn với hồ sơ nhân sự để tạo yêu cầu đổi ca.',
      );
    }

    if (actor.employeeId === dto.targetEmployeeId) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Không thể tạo yêu cầu đổi ca với chính mình.',
      );
    }

    const now = nowUtc();
    const requestorShift = await this.prisma.shift.findFirst({
      where: { id: dto.requestorShiftId, tenantId },
    });

    if (!requestorShift || requestorShift.employeeId !== actor.employeeId) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy ca làm việc thuộc quyền sở hữu của bạn.',
      );
    }

    if (
      requestorShift.status !== ShiftStatus.published &&
      requestorShift.status !== ShiftStatus.confirmed
    ) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Chỉ được phép đổi các ca đã công bố (published hoặc confirmed).',
      );
    }

    if (requestorShift.startTime.getTime() <= now.getTime()) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Không thể gửi yêu cầu đổi ca đối với ca đã bắt đầu hoặc đã qua.',
      );
    }

    const targetEmployee = await this.employeeService.getActiveEmployeeOrThrow(
      tenantId,
      dto.targetEmployeeId,
    );

    let targetShift: Shift | null = null;
    if (dto.targetShiftId) {
      targetShift = await this.prisma.shift.findFirst({
        where: { id: dto.targetShiftId, tenantId },
      });
      if (!targetShift || targetShift.employeeId !== targetEmployee.id) {
        throw new BusinessException(
          ErrorCode.ERR_NOT_FOUND,
          'Ca đối ứng không tồn tại hoặc không thuộc về đồng nghiệp được chọn.',
        );
      }
      if (targetShift.branchId !== requestorShift.branchId) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          'Hai ca hoán đổi phải thuộc cùng một chi nhánh làm việc.',
        );
      }
      if (
        targetShift.status !== ShiftStatus.published &&
        targetShift.status !== ShiftStatus.confirmed
      ) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          'Ca đối ứng phải ở trạng thái published hoặc confirmed.',
        );
      }
      if (targetShift.startTime.getTime() <= now.getTime()) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          'Ca đối ứng đã bắt đầu hoặc đã qua.',
        );
      }
    }

    const excludeIds = [
      requestorShift.id,
      ...(targetShift ? [targetShift.id] : []),
    ];

    // Pre-check HC2 & HC3 trước khi gửi đơn để không tạo đơn bất khả thi
    await this.assertEmployeeHardConstraintsInTx(this.prisma, {
      tenantId,
      employeeId: targetEmployee.id,
      newStartUtc: requestorShift.startTime,
      newEndUtc: requestorShift.endTime,
      excludeShiftIds: excludeIds,
    });

    if (targetShift) {
      await this.assertEmployeeHardConstraintsInTx(this.prisma, {
        tenantId,
        employeeId: actor.employeeId,
        newStartUtc: targetShift.startTime,
        newEndUtc: targetShift.endTime,
        excludeShiftIds: excludeIds,
      });
    }

    const createdSwap = await this.prisma.shiftSwapRequest.create({
      data: {
        tenantId,
        branchId: requestorShift.branchId,
        requestorId: actor.employeeId,
        requestorShiftId: requestorShift.id,
        targetEmployeeId: targetEmployee.id,
        targetShiftId: targetShift?.id ?? null,
        reason: dto.reason,
        status: 'pending',
      },
    });

    await this.notificationService.notifyEmployees({
      tenantId,
      employeeIds: [targetEmployee.id],
      excludeUserId: actor.userId,
      type: NOTIFICATION_TYPES.SHIFT_SWAP_REQUESTED,
      title: 'Bạn nhận được một lời đề nghị đổi / nhường ca',
      body: `Đồng nghiệp vừa gửi yêu cầu đổi ca làm việc với bạn. Vui lòng xem chi tiết và phản hồi.`,
      relatedEntityId: createdSwap.id,
    });

    return createdSwap;
  }

  async peerRespondSwap(
    tenantId: string,
    actor: AuthenticatedUser,
    swapId: string,
    dto: PeerRespondSwapDto,
  ): Promise<ShiftSwapRequest> {
    const swap = await this.prisma.shiftSwapRequest.findFirst({
      where: { id: swapId, tenantId },
    });
    if (!swap) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy yêu cầu đổi ca.',
      );
    }

    if (swap.targetEmployeeId !== actor.employeeId) {
      throw new BusinessException(
        ErrorCode.ERR_FORBIDDEN_ROLE,
        'Chỉ đồng nghiệp được đề nghị đổi ca mới có quyền xác nhận bước này.',
      );
    }

    if (swap.status !== 'pending') {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        `Yêu cầu đổi ca đang ở trạng thái "${swap.status}", không thể phản hồi lại.`,
      );
    }

    const updatedSwap = await this.prisma.shiftSwapRequest.update({
      where: { id: swap.id },
      data: dto.accept
        ? { status: 'peer_approved' }
        : { status: 'rejected', resolvedAt: nowUtc() },
    });

    if (dto.accept) {
      await Promise.all([
        this.notificationService.notifyEmployees({
          tenantId,
          employeeIds: [swap.requestorId],
          excludeUserId: actor.userId,
          type: NOTIFICATION_TYPES.SHIFT_SWAP_PEER_RESPONDED,
          title: 'Đồng nghiệp đã đồng ý đổi ca',
          body: 'Đồng nghiệp đã chấp thuận yêu cầu đổi ca của bạn, đơn đang chờ Quản lý phê duyệt cuối cùng.',
          relatedEntityId: swap.id,
        }),
        this.notificationService.notifyBranchRoles({
          tenantId,
          branchId: swap.branchId,
          roles: [BranchRole.manager, BranchRole.owner],
          excludeUserId: actor.userId,
          type: NOTIFICATION_TYPES.SHIFT_SWAP_PEER_RESPONDED,
          title: 'Có đơn đổi ca mới chờ Quản lý phê duyệt',
          body: 'Hai nhân sự đã thống nhất đổi ca làm việc, vui lòng kiểm tra và duyệt đơn.',
          relatedEntityId: swap.id,
        }),
      ]);
    } else {
      await this.notificationService.notifyEmployees({
        tenantId,
        employeeIds: [swap.requestorId],
        excludeUserId: actor.userId,
        type: NOTIFICATION_TYPES.SHIFT_SWAP_PEER_RESPONDED,
        title: 'Đồng nghiệp đã từ chối đổi ca',
        body: 'Yêu cầu đổi ca của bạn không được đồng nghiệp chấp thuận.',
        relatedEntityId: swap.id,
      });
    }

    return updatedSwap;
  }

  async cancelSwapRequest(
    tenantId: string,
    actor: AuthenticatedUser,
    swapId: string,
  ): Promise<ShiftSwapRequest> {
    const swap = await this.prisma.shiftSwapRequest.findFirst({
      where: { id: swapId, tenantId },
    });
    if (!swap) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy yêu cầu đổi ca.',
      );
    }

    if (swap.requestorId !== actor.employeeId) {
      throw new BusinessException(
        ErrorCode.ERR_FORBIDDEN_ROLE,
        'Chỉ người tạo yêu cầu đổi ca mới có thể hủy đơn này.',
      );
    }

    if (swap.status !== 'pending' && swap.status !== 'peer_approved') {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        `Không thể hủy đơn đổi ca đang ở trạng thái "${swap.status}".`,
      );
    }

    return this.prisma.shiftSwapRequest.update({
      where: { id: swap.id },
      data: {
        status: 'cancelled',
        resolvedAt: nowUtc(),
      },
    });
  }

  async reviewSwapRequest(
    tenantId: string,
    actor: AuthenticatedUser,
    swapId: string,
    dto: ReviewSwapRequestDto,
  ): Promise<ShiftSwapRequest> {
    const swap = await this.prisma.shiftSwapRequest.findFirst({
      where: { id: swapId, tenantId },
    });
    if (!swap) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy yêu cầu đổi ca.',
      );
    }

    this.employeeService.assertEmployeeInBranchScope(actor, swap.branchId, [
      BranchRole.owner,
      BranchRole.manager,
    ]);

    if (swap.status !== 'peer_approved') {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Quản lý chỉ có thể phê duyệt sau khi đồng nghiệp đã đồng ý (status = peer_approved).',
      );
    }

    const approved = dto.approved ?? true;
    const now = nowUtc();

    if (!approved) {
      const rejectedSwap = await this.prisma.shiftSwapRequest.update({
        where: { id: swap.id },
        data: {
          status: 'rejected',
          approvedBy: actor.userId,
          resolvedAt: now,
        },
      });

      await this.notificationService.notifyEmployees({
        tenantId,
        employeeIds: [swap.requestorId, swap.targetEmployeeId],
        excludeUserId: actor.userId,
        type: NOTIFICATION_TYPES.SHIFT_SWAP_RESOLVED,
        title: 'Yêu cầu đổi ca không được Quản lý phê duyệt',
        body: 'Quản lý đã từ chối yêu cầu đổi ca làm việc. Lịch ca ban đầu được giữ nguyên.',
        relatedEntityId: swap.id,
      });

      return rejectedSwap;
    }

    const lockKeys = [
      `shift-emp:${swap.requestorId}`,
      `shift-emp:${swap.targetEmployeeId}`,
    ];

    const approvedSwapResult = await this.withMultiAdvisoryLocks(
      lockKeys,
      async (tx) => {
      const freshSwap = await tx.shiftSwapRequest.findUniqueOrThrow({
        where: { id: swap.id },
      });
      if (freshSwap.status !== 'peer_approved') {
        throw new BusinessException(
          ErrorCode.ERR_CONFLICT,
          'Yêu cầu đổi ca này vừa được xử lý bởi người khác.',
        );
      }

      const [reqEmp, targetEmp, reqShift] = await Promise.all([
        this.assertActiveEmployeeInTx(tx, tenantId, freshSwap.requestorId),
        this.assertActiveEmployeeInTx(tx, tenantId, freshSwap.targetEmployeeId),
        tx.shift.findFirst({
          where: { id: freshSwap.requestorShiftId, tenantId },
        }),
      ]);

      if (
        !reqShift ||
        reqShift.employeeId !== reqEmp.id ||
        reqShift.status === ShiftStatus.cancelled ||
        reqShift.startTime.getTime() <= now.getTime()
      ) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          'Ca làm việc gốc không còn hợp lệ để thực hiện hoán đổi.',
        );
      }

      const targetShift = freshSwap.targetShiftId
        ? await tx.shift.findFirst({
            where: { id: freshSwap.targetShiftId, tenantId },
          })
        : null;

      if (freshSwap.targetShiftId) {
        if (
          !targetShift ||
          targetShift.employeeId !== targetEmp.id ||
          targetShift.status === ShiftStatus.cancelled ||
          targetShift.startTime.getTime() <= now.getTime()
        ) {
          throw new BusinessException(
            ErrorCode.ERR_VALIDATION,
            'Ca đối ứng không còn hợp lệ để thực hiện hoán đổi.',
          );
        }
      }

      const excludeIds = [
        reqShift.id,
        ...(targetShift ? [targetShift.id] : []),
      ];

      await this.assertEmployeeHardConstraintsInTx(tx, {
        tenantId,
        employeeId: targetEmp.id,
        newStartUtc: reqShift.startTime,
        newEndUtc: reqShift.endTime,
        excludeShiftIds: excludeIds,
      });

      if (targetShift) {
        await this.assertEmployeeHardConstraintsInTx(tx, {
          tenantId,
          employeeId: reqEmp.id,
          newStartUtc: targetShift.startTime,
          newEndUtc: targetShift.endTime,
          excludeShiftIds: excludeIds,
        });
      }

      await tx.shift.update({
        where: { id: reqShift.id },
        data: {
          employeeId: targetEmp.id,
          homeBranchId: targetEmp.branchId,
          status: ShiftStatus.published,
          confirmedBy: null,
        },
      });

      if (targetShift) {
        await tx.shift.update({
          where: { id: targetShift.id },
          data: {
            employeeId: reqEmp.id,
            homeBranchId: reqEmp.branchId,
            status: ShiftStatus.published,
            confirmedBy: null,
          },
        });
      }

      return tx.shiftSwapRequest.update({
        where: { id: freshSwap.id },
        data: {
          status: 'approved',
          approvedBy: actor.userId,
          resolvedAt: now,
        },
      });
    });

    await this.notificationService.notifyEmployees({
      tenantId,
      employeeIds: [swap.requestorId, swap.targetEmployeeId],
      excludeUserId: actor.userId,
      type: NOTIFICATION_TYPES.SHIFT_SWAP_RESOLVED,
      title: 'Yêu cầu đổi ca đã được Quản lý phê duyệt',
      body: 'Lịch ca làm việc của bạn đã được cập nhật theo đơn đổi ca vừa được duyệt.',
      relatedEntityId: swap.id,
    });

    return approvedSwapResult;
  }

  // ───────────────────────── S8: Hỗ trợ Nhân sự Liên Chi nhánh ─────────────────────────

  async listSupportRequests(
    tenantId: string,
    actor: AuthenticatedUser,
    query: FilterSupportRequestDto,
  ): Promise<PaginatedResult<BranchSupportRequest>> {
    const scope = this.employeeService.resolveAccessibleBranchIds(actor, [
      BranchRole.owner,
      BranchRole.manager,
    ]);

    const where: Prisma.BranchSupportRequestWhereInput = {
      tenantId,
      ...(query.status ? { status: query.status } : {}),
    };

    if (scope !== 'ALL') {
      if (scope.length === 0) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Bạn không có quyền xem phiếu mượn nhân sự liên chi nhánh.',
        );
      }
      if (query.branchId && !scope.includes(query.branchId)) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Bạn không có quyền truy cập dữ liệu của chi nhánh này.',
        );
      }
      const allowed = query.branchId ? [query.branchId] : scope;
      where.OR = [
        { requestingBranchId: { in: allowed } },
        { providingBranchId: { in: allowed } },
      ];
    } else if (query.branchId) {
      where.OR = [
        { requestingBranchId: query.branchId },
        { providingBranchId: query.branchId },
      ];
    }

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.branchSupportRequest.count({ where }),
      this.prisma.branchSupportRequest.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: {
          requestingBranch: { select: { id: true, code: true, name: true } },
          providingBranch: { select: { id: true, code: true, name: true } },
        },
      }),
    ]);

    return {
      items: rows,
      meta: PaginationMetaDto.create(total, query.page, query.limit),
    };
  }

  async createSupportRequest(
    tenantId: string,
    actor: AuthenticatedUser,
    dto: CreateSupportRequestDto,
  ): Promise<BranchSupportRequest> {
    if (dto.requestingBranchId === dto.providingBranchId) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Chi nhánh xin hỗ trợ và chi nhánh cung cấp phải là hai chi nhánh khác nhau.',
      );
    }

    this.employeeService.assertEmployeeInBranchScope(
      actor,
      dto.requestingBranchId,
      [BranchRole.owner, BranchRole.manager],
    );

    await Promise.all([
      this.tenantService.getActiveBranchOrThrow(
        tenantId,
        dto.requestingBranchId,
      ),
      this.tenantService.getActiveBranchOrThrow(
        tenantId,
        dto.providingBranchId,
      ),
    ]);

    const template = await this.prisma.shiftTemplate.findFirst({
      where: {
        id: dto.shiftTemplateId,
        tenantId,
        branchId: dto.requestingBranchId,
        deletedAt: null,
      },
    });
    if (!template) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Khung ca không tồn tại tại chi nhánh xin hỗ trợ.',
      );
    }

    const workDate = this.parseYmdOrThrow(dto.workDate, 'workDate');

    return this.prisma.branchSupportRequest.create({
      data: {
        tenantId,
        requestingBranchId: dto.requestingBranchId,
        providingBranchId: dto.providingBranchId,
        shiftTemplateId: template.id,
        workDate,
        quantity: dto.quantity ?? 1,
        reason: dto.reason ?? null,
        status: 'pending',
        createdBy: actor.userId,
      },
    });
  }

  async resolveSupportRequest(
    tenantId: string,
    actor: AuthenticatedUser,
    requestId: string,
    dto: ResolveSupportRequestDto,
  ): Promise<BranchSupportRequest> {
    const reqRow = await this.prisma.branchSupportRequest.findFirst({
      where: { id: requestId, tenantId },
    });
    if (!reqRow) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy phiếu mượn nhân sự liên chi nhánh.',
      );
    }

    // Chỉ quản lý của chi nhánh cho mượn người (hoặc owner) mới có quyền duyệt cử người đi
    this.employeeService.assertEmployeeInBranchScope(
      actor,
      reqRow.providingBranchId,
      [BranchRole.owner, BranchRole.manager],
    );

    if (reqRow.status !== 'pending') {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        `Phiếu hỗ trợ này đã được xử lý trước đó (status = ${reqRow.status}).`,
      );
    }

    const now = nowUtc();
    if (dto.action === 'reject') {
      return this.prisma.branchSupportRequest.update({
        where: { id: reqRow.id },
        data: {
          status: 'rejected',
          resolvedBy: actor.userId,
          resolvedAt: now,
        },
      });
    }

    const uniqueEmpIds = [...new Set(dto.assignedEmployeeIds ?? [])];
    if (uniqueEmpIds.length === 0) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Vui lòng chọn danh sách nhân sự (assignedEmployeeIds) để cử sang hỗ trợ.',
      );
    }
    if (uniqueEmpIds.length > reqRow.quantity) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        `Số nhân sự cử đi (${uniqueEmpIds.length}) vượt quá số lượng yêu cầu (${reqRow.quantity}).`,
      );
    }

    const [requestingBranch, template] = await Promise.all([
      this.tenantService.getActiveBranchOrThrow(
        tenantId,
        reqRow.requestingBranchId,
      ),
      this.prisma.shiftTemplate.findFirst({
        where: {
          id: reqRow.shiftTemplateId,
          tenantId,
          branchId: reqRow.requestingBranchId,
          deletedAt: null,
        },
      }),
    ]);

    if (!template) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Khung ca yêu cầu hỗ trợ không còn tồn tại.',
      );
    }

    const workDateYmd = this.formatYmd(reqRow.workDate);
    const { startUtc, endUtc } = resolveShiftWindowUtc({
      workDateYmd,
      startTimeHm: this.dbTimeToHm(template.startTime),
      endTimeHm: this.dbTimeToHm(template.endTime),
      isOvernight: template.isOvernight,
      timezone: requestingBranch.timezone,
    });

    const lockKeys = [
      `shift-slot:${reqRow.requestingBranchId}:${template.id}:${startUtc.toISOString()}`,
      ...uniqueEmpIds.map((id) => `shift-emp:${id}`),
    ];

    return this.withMultiAdvisoryLocks(lockKeys, async (tx) => {
      if (template.maxEmployees !== null) {
        const currentCount = await tx.shift.count({
          where: {
            tenantId,
            branchId: reqRow.requestingBranchId,
            shiftTemplateId: template.id,
            startTime: startUtc,
            status: { not: ShiftStatus.cancelled },
          },
        });

        if (currentCount + uniqueEmpIds.length > template.maxEmployees) {
          throw new BusinessException(
            ErrorCode.ERR_SHIFT_MAX_CAPACITY,
            `Ca "${template.name}" tại chi nhánh nhận hỗ trợ không đủ chỗ trống (tối đa ${template.maxEmployees} người).`,
          );
        }
      }

      for (const empId of uniqueEmpIds) {
        const emp = await this.assertActiveEmployeeInTx(tx, tenantId, empId);
        if (emp.branchId !== reqRow.providingBranchId) {
          throw new BusinessException(
            ErrorCode.ERR_VALIDATION,
            `Nhân sự ${emp.employeeCode} không thuộc biên chế của chi nhánh cung cấp hỗ trợ.`,
          );
        }

        await this.assertEmployeeHardConstraintsInTx(tx, {
          tenantId,
          employeeId: emp.id,
          newStartUtc: startUtc,
          newEndUtc: endUtc,
        });

        await tx.shift.create({
          data: {
            tenantId,
            branchId: reqRow.requestingBranchId,
            homeBranchId: reqRow.providingBranchId,
            employeeId: emp.id,
            shiftTemplateId: template.id,
            startTime: startUtc,
            endTime: endUtc,
            status: ShiftStatus.published,
          },
        });
      }

      return tx.branchSupportRequest.update({
        where: { id: reqRow.id },
        data: {
          status: 'fulfilled',
          assignedEmployeeId: uniqueEmpIds[0]!,
          resolvedBy: actor.userId,
          resolvedAt: now,
        },
      });
    });
  }

  // ───────────────────────── S9: API Nội bộ cho Phân hệ Chấm công ─────────────────────────

  /**
   * Tìm ca làm việc phù hợp nhất cho nhân viên tại chi nhánh đặt Kiosk
   * vào thời điểm quẹt thẻ (hỗ trợ check-in sớm 90 phút và ca qua đêm).
   */
  async findMatchingShiftForAttendance(params: {
    tenantId: string;
    branchId: string;
    employeeId: string;
    timestampUtc: Date;
  }): Promise<(Shift & { shiftTemplate: ShiftTemplate | null }) | null> {
    const earliestStart = new Date(params.timestampUtc.getTime() + 90 * 60_000);
    const latestEnd = new Date(params.timestampUtc.getTime() - 240 * 60_000);

    const candidates = await this.prisma.shift.findMany({
      where: {
        tenantId: params.tenantId,
        branchId: params.branchId,
        employeeId: params.employeeId,
        status: {
          in: [
            ShiftStatus.published,
            ShiftStatus.confirmed,
            ShiftStatus.completed,
          ],
        },
        startTime: { lte: earliestStart },
        endTime: { gte: latestEnd },
      },
      include: { shiftTemplate: true },
      orderBy: { startTime: 'asc' },
    });

    if (candidates.length === 0) {
      return null;
    }

    // Ưu tiên ca đang diễn ra hoặc có mốc startTime gần nhất với thời điểm quẹt thẻ
    candidates.sort((a, b) => {
      const distA = Math.abs(
        a.startTime.getTime() - params.timestampUtc.getTime(),
      );
      const distB = Math.abs(
        b.startTime.getTime() - params.timestampUtc.getTime(),
      );
      return distA - distB;
    });

    return candidates[0] ?? null;
  }

  async getShiftForAttendanceSummary(
    tenantId: string,
    shiftId: string,
  ): Promise<(Shift & { shiftTemplate: ShiftTemplate | null }) | null> {
    return this.prisma.shift.findFirst({
      where: {
        id: shiftId,
        tenantId,
      },
      include: { shiftTemplate: true },
    });
  }

  async findUpcomingShiftForEmployeeOnBranch(params: {
    tenantId: string;
    branchId: string;
    employeeId: string;
    afterUtc: Date;
    untilUtc: Date;
  }): Promise<(Shift & { shiftTemplate: ShiftTemplate | null }) | null> {
    return this.prisma.shift.findFirst({
      where: {
        tenantId: params.tenantId,
        branchId: params.branchId,
        employeeId: params.employeeId,
        status: {
          in: [ShiftStatus.published, ShiftStatus.confirmed],
        },
        startTime: {
          gt: params.afterUtc,
          lte: params.untilUtc,
        },
      },
      include: { shiftTemplate: true },
      orderBy: { startTime: 'asc' },
    });
  }

  async markShiftCompletedFromAttendance(
    tenantId: string,
    shiftId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const client = tx ?? this.prisma;
    await client.shift.updateMany({
      where: {
        id: shiftId,
        tenantId,
        status: {
          in: [ShiftStatus.published, ShiftStatus.confirmed],
        },
      },
      data: {
        status: ShiftStatus.completed,
      },
    });
  }

  async listActiveShiftsForEmployeeInRange(params: {
    tenantId: string;
    employeeId: string;
    rangeStartUtc: Date;
    rangeEndUtc: Date;
  }): Promise<Array<Shift & { shiftTemplate: ShiftTemplate | null }>> {
    return this.prisma.shift.findMany({
      where: {
        tenantId: params.tenantId,
        employeeId: params.employeeId,
        status: {
          in: [ShiftStatus.published, ShiftStatus.confirmed],
        },
        startTime: {
          gte: params.rangeStartUtc,
          lte: params.rangeEndUtc,
        },
      },
      include: { shiftTemplate: true },
      orderBy: { startTime: 'asc' },
    });
  }

  async cancelShiftsForApprovedLeave(
    params: {
      tenantId: string;
      shiftIds: string[];
    },
    tx?: Prisma.TransactionClient,
  ): Promise<number> {
    if (params.shiftIds.length === 0) {
      return 0;
    }

    const client = tx ?? this.prisma;
    const now = nowUtc();

    const updated = await client.shift.updateMany({
      where: {
        tenantId: params.tenantId,
        id: { in: params.shiftIds },
        status: {
          in: [ShiftStatus.published, ShiftStatus.confirmed],
        },
      },
      data: {
        status: ShiftStatus.cancelled,
      },
    });

    await client.shiftSwapRequest.updateMany({
      where: {
        tenantId: params.tenantId,
        OR: [
          { requestorShiftId: { in: params.shiftIds } },
          { targetShiftId: { in: params.shiftIds } },
        ],
        status: { in: ['pending', 'peer_approved'] },
      },
      data: {
        status: 'cancelled',
        resolvedAt: now,
      },
    });

    return updated.count;
  }

  // ───────────────────────── Private Core Engine Helpers ─────────────────────────

  private async assertActiveEmployeeInTx(
    tx: Prisma.TransactionClient,
    tenantId: string,
    employeeId: string,
  ) {
    return this.employeeService.getActiveEmployeeOrThrow(
      tenantId,
      employeeId,
      tx,
    );
  }

  private async assertEmployeeHardConstraintsInTx(
    tx: Prisma.TransactionClient | PrismaService,
    params: {
      tenantId: string;
      employeeId: string;
      newStartUtc: Date;
      newEndUtc: Date;
      excludeShiftIds?: string[];
    },
  ): Promise<void> {
    const windowStart = new Date(params.newStartUtc.getTime() - REST_WINDOW_MS);
    const windowEnd = new Date(params.newEndUtc.getTime() + REST_WINDOW_MS);

    const nearbyShifts = await tx.shift.findMany({
      where: {
        tenantId: params.tenantId,
        employeeId: params.employeeId,
        status: { not: ShiftStatus.cancelled },
        ...(params.excludeShiftIds && params.excludeShiftIds.length > 0
          ? { id: { notIn: params.excludeShiftIds } }
          : {}),
        startTime: { lt: windowEnd },
        endTime: { gt: windowStart },
      },
      select: { id: true, startTime: true, endTime: true },
    });

    for (const existing of nearbyShifts) {
      if (
        doTimeWindowsOverlap(
          params.newStartUtc,
          params.newEndUtc,
          existing.startTime,
          existing.endTime,
        )
      ) {
        throw new BusinessException(
          ErrorCode.ERR_SHIFT_OVERLAP,
          'Nhân viên đã được xếp một ca làm việc khác giao với khung giờ này.',
        );
      }
    }

    for (const existing of nearbyShifts) {
      if (
        !hasMinimumRestPeriod(
          params.newStartUtc,
          params.newEndUtc,
          existing.startTime,
          existing.endTime,
          MIN_SHIFT_REST_HOURS,
        )
      ) {
        throw new BusinessException(
          ErrorCode.ERR_SHIFT_REST_PERIOD,
          `Khoảng nghỉ giữa hai ca liên tiếp của nhân sự chưa đủ tối thiểu ${MIN_SHIFT_REST_HOURS} tiếng.`,
        );
      }
    }
  }

  /**
   * Khóa nhiều khóa Advisory Lock theo thứ tự bảng chữ cái để triệt tiêu 100% Deadlock.
   */
  private async withMultiAdvisoryLocks<T>(
    lockKeys: string[],
    callback: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    const sortedUniqueKeys = [...new Set(lockKeys)].sort();
    return this.prisma.$transaction(async (tx) => {
      for (const key of sortedUniqueKeys) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key})::bigint)`;
      }
      return callback(tx);
    });
  }

  private assertBeforeAvailabilityCutoff(
    workDateYmd: string,
    branch: {
      timezone: string;
      availabilityCutoffDay: number;
      availabilityCutoffTime: string;
    },
  ): void {
    const tz = branch.timezone || DEFAULT_TIMEZONE;
    const targetLocal = dayjs.tz(workDateYmd, 'YYYY-MM-DD', tz);
    const nowLocal = dayjs.utc(nowUtc()).tz(tz);

    if (targetLocal.isBefore(nowLocal.startOf('day'))) {
      throw new BusinessException(
        ErrorCode.ERR_CUTOFF_TIME_PASSED,
        'Không thể đăng ký hoặc chỉnh sửa lịch rảnh cho ngày trong quá khứ.',
      );
    }

    // Xác định Thứ Hai đầu tuần của ngày đăng ký (Mon=1..Sat=6, Sun=0)
    const dow = targetLocal.day();
    const offsetToMonday = dow === 0 ? 6 : dow - 1;
    const weekMonday = targetLocal.subtract(offsetToMonday, 'day').startOf('day');
    const prevWeekMonday = weekMonday.subtract(7, 'day');

    const cutoffOffsetFromPrevMonday =
      branch.availabilityCutoffDay === 0
        ? 6
        : branch.availabilityCutoffDay - 1;
    const cutoffDateYmd = prevWeekMonday
      .add(cutoffOffsetFromPrevMonday, 'day')
      .format('YYYY-MM-DD');

    const cutoffInstant = dayjs.tz(
      `${cutoffDateYmd} ${branch.availabilityCutoffTime}`,
      'YYYY-MM-DD HH:mm',
      tz,
    );

    if (nowLocal.isAfter(cutoffInstant)) {
      throw new BusinessException(
        ErrorCode.ERR_CUTOFF_TIME_PASSED,
        `Đã quá hạn chốt nộp lịch rảnh hàng tuần (${cutoffDateYmd} ${branch.availabilityCutoffTime}).`,
      );
    }
  }

  private validateTemplateTimingsAndCapacity(params: {
    startMin: number;
    endMin: number;
    isOvernight: boolean;
    breakMinutes: number;
    minEmployees: number;
    maxEmployees: number | null;
  }): void {
    if (!params.isOvernight && params.endMin <= params.startMin) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Ca trong ngày (isOvernight = false) bắt buộc có endTime lớn hơn startTime.',
      );
    }

    const totalMinutes = params.isOvernight
      ? 24 * 60 - params.startMin + params.endMin
      : params.endMin - params.startMin;

    if (totalMinutes <= 0 || totalMinutes > MAX_SHIFT_DURATION_MINUTES) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Tổng thời lượng ca phải lớn hơn 0 và không vượt quá 16 giờ.',
      );
    }

    if (params.breakMinutes >= totalMinutes) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Thời gian nghỉ giữa ca (breakDurationMinutes) phải nhỏ hơn tổng thời lượng ca.',
      );
    }

    if (
      params.maxEmployees !== null &&
      params.maxEmployees < params.minEmployees
    ) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Số nhân sự tối đa (maxEmployees) không được nhỏ hơn số tối thiểu (minEmployees).',
      );
    }
  }

  private async getShiftViewById(
    tenantId: string,
    shiftId: string,
  ): Promise<ShiftCalendarItemView> {
    const row = await this.prisma.shift.findFirstOrThrow({
      where: { id: shiftId, tenantId },
      include: {
        employee: { select: { id: true, employeeCode: true, fullName: true } },
        shiftTemplate: {
          select: {
            id: true,
            code: true,
            name: true,
            isOvernight: true,
            breakDurationMinutes: true,
            allowLateMinutes: true,
            allowEarlyLeaveMinutes: true,
          },
        },
      },
    });

    return {
      id: row.id,
      branchId: row.branchId,
      homeBranchId: row.homeBranchId,
      employee: row.employee,
      shiftTemplate: row.shiftTemplate,
      startTime: row.startTime,
      endTime: row.endTime,
      status: row.status,
      confirmedBy: row.confirmedBy,
    };
  }

  private isOwnerOrBranchManager(actor: AuthenticatedUser): boolean {
    return actor.branchRoles.some(
      (r) => r.role === BranchRole.owner || r.role === BranchRole.manager,
    );
  }

  private hmToDbTime(hm: string): Date {
    return new Date(`1970-01-01T${hm}:00.000Z`);
  }

  private dbTimeToHm(date: Date): string {
    return date.toISOString().slice(11, 16);
  }

  private hmToMinutes(hm: string): number {
    const [h, m] = hm.split(':').map((v) => Number.parseInt(v, 10));
    return (h ?? 0) * 60 + (m ?? 0);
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

  private toTemplateView(row: ShiftTemplate): ShiftTemplateView {
    return {
      id: row.id,
      tenantId: row.tenantId,
      branchId: row.branchId,
      name: row.name,
      code: row.code,
      startTime: this.dbTimeToHm(row.startTime),
      endTime: this.dbTimeToHm(row.endTime),
      isOvernight: row.isOvernight,
      breakDurationMinutes: row.breakDurationMinutes,
      allowLateMinutes: row.allowLateMinutes,
      allowEarlyLeaveMinutes: row.allowEarlyLeaveMinutes,
      minEmployees: row.minEmployees,
      maxEmployees: row.maxEmployees,
      createdAt: row.createdAt,
    };
  }

  private toAvailabilityView(row: EmployeeAvailability): AvailabilityView {
    return {
      id: row.id,
      branchId: row.branchId,
      employeeId: row.employeeId,
      date: this.formatYmd(row.date),
      startTime: this.dbTimeToHm(row.startTime),
      endTime: this.dbTimeToHm(row.endTime),
      isAvailable: row.isAvailable,
      note: row.note,
      createdAt: row.createdAt,
    };
  }
}
