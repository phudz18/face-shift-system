import { Injectable } from '@nestjs/common';
import {
  AuditAction,
  Prisma,
  type Branch,
  type Department,
  type Holiday,
} from '@prisma/client';
import {
  BusinessException,
  ErrorCode,
} from '../../common/constants/error-codes.constant.js';
import {
  DEFAULT_AUTO_CLOCKOUT_HOURS,
  DEFAULT_FACE_MATCH_THRESHOLD,
  DEFAULT_MAX_FACE_RETRIES,
} from '../../common/constants/system.constant.js';
import type { PaginatedResult } from '../../common/dto/api-response.dto.js';
import { PaginationMetaDto } from '../../common/dto/pagination-meta.dto.js';
import type { PaginationDto } from '../../common/dto/pagination.dto.js';
import { nowUtc } from '../../common/utils/date-time.util.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { AUDIT_TABLES } from '../audit/dto/filter-audit-log.dto.js';
import type { CreateBranchDto, UpdateBranchDto } from './dto/create-branch.dto.js';
import type {
  CreateDepartmentDto,
  UpdateDepartmentDto,
} from './dto/create-department.dto.js';
import type {
  CreateHolidayDto,
  FilterHolidayDto,
  UpdateHolidayDto,
} from './dto/holiday.dto.js';
import type { UpdateSettingsDto } from './dto/update-settings.dto.js';

export interface TenantSettingsView {
  faceMatchThreshold: number;
  maxFaceRetries: number;
  autoClockoutHours: number;
  updatedAt: Date | null;
}

export interface TenantOverview {
  tenant: {
    id: string;
    name: string;
    code: string;
    status: string;
  };
  settings: TenantSettingsView;
}

export interface HolidayView {
  id: string;
  tenantId: string | null;
  branchId: string | null;
  name: string;
  startDate: string;
  endDate: string;
  isPaid: boolean;
  multiplierRate: number;
  createdAt: Date;
}

export type BranchWithDepartments = Branch & { departments: Department[] };

export type BranchCloseGuard = (
  tenantId: string,
  branchId: string,
) => Promise<void>;

export type DepartmentDeleteGuard = (
  tenantId: string,
  branchId: string,
  departmentId: string,
) => Promise<void>;

export type HolidayPeriodLockGuard = (params: {
  tenantId: string;
  branchId: string | null;
  startDate: Date;
  endDate: Date;
}) => Promise<void>;

@Injectable()
export class TenantService {
  private readonly branchCloseGuards: BranchCloseGuard[] = [];
  private readonly departmentDeleteGuards: DepartmentDeleteGuard[] = [];
  private readonly holidayPeriodLockGuards: HolidayPeriodLockGuard[] = [];

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  registerBranchCloseGuard(guard: BranchCloseGuard): void {
    this.branchCloseGuards.push(guard);
  }

  registerDepartmentDeleteGuard(guard: DepartmentDeleteGuard): void {
    this.departmentDeleteGuards.push(guard);
  }

  registerHolidayPeriodLockGuard(guard: HolidayPeriodLockGuard): void {
    this.holidayPeriodLockGuards.push(guard);
  }

  // ───────────────────────── T1, T2: Công ty & Cấu hình ─────────────────────────

  async getSettings(tenantId: string): Promise<TenantOverview> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      include: { settings: true },
    });

    if (!tenant) {
      throw new BusinessException(
        ErrorCode.ERR_TENANT_NOT_FOUND,
        'Không tìm thấy thông tin tổ chức.',
      );
    }

    return {
      tenant: {
        id: tenant.id,
        name: tenant.name,
        code: tenant.code,
        status: tenant.status,
      },
      settings: this.toSettingsView(tenant.settings),
    };
  }

  async updateSettings(
    tenantId: string,
    dto: UpdateSettingsDto,
  ): Promise<TenantOverview> {
    if (
      dto.faceMatchThreshold === undefined &&
      dto.maxFaceRetries === undefined &&
      dto.autoClockoutHours === undefined
    ) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Cần cung cấp ít nhất một thông số cấu hình để cập nhật.',
      );
    }

    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      include: { settings: true },
    });
    if (!tenant) {
      throw new BusinessException(
        ErrorCode.ERR_TENANT_NOT_FOUND,
        'Không tìm thấy thông tin tổ chức.',
      );
    }

    const beforeSettings = this.toSettingsView(tenant.settings);

    const savedSettings = await this.prisma.tenantSettings.upsert({
      where: { tenantId },
      update: {
        faceMatchThreshold: dto.faceMatchThreshold,
        maxFaceRetries: dto.maxFaceRetries,
        autoClockoutHours: dto.autoClockoutHours,
      },
      create: {
        tenantId,
        faceMatchThreshold:
          dto.faceMatchThreshold ?? DEFAULT_FACE_MATCH_THRESHOLD,
        maxFaceRetries: dto.maxFaceRetries ?? DEFAULT_MAX_FACE_RETRIES,
        autoClockoutHours: dto.autoClockoutHours ?? DEFAULT_AUTO_CLOCKOUT_HOURS,
      },
    });

    const updatedOverview = await this.getSettings(tenantId);

    await this.auditService.record({
      tenantId,
      action: AuditAction.UPDATE,
      targetTable: AUDIT_TABLES.TENANT_SETTINGS,
      targetId: savedSettings.id,
      oldValues: { ...beforeSettings },
      newValues: { ...updatedOverview.settings },
    });

    return updatedOverview;
  }

  // ───────────────────────── T3, T4: Đọc Chi nhánh ─────────────────────────

  async listBranches(
    tenantId: string,
    query: PaginationDto,
  ): Promise<PaginatedResult<Branch & { departmentCount: number }>> {
    const search = query.search?.trim();
    const where: Prisma.BranchWhereInput = {
      tenantId,
      deletedAt: null,
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { code: { contains: search, mode: 'insensitive' } },
              { address: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.branch.count({ where }),
      this.prisma.branch.findMany({
        where,
        orderBy: { createdAt: 'asc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: { _count: { select: { departments: true } } },
      }),
    ]);

    const items = rows.map(({ _count, ...branch }) => ({
      ...branch,
      departmentCount: _count.departments,
    }));

    return {
      items,
      meta: PaginationMetaDto.create(total, query.page, query.limit),
    };
  }

  async getBranch(
    tenantId: string,
    branchId: string,
  ): Promise<BranchWithDepartments> {
    const branch = await this.prisma.branch.findFirst({
      where: { id: branchId, tenantId, deletedAt: null },
      include: { departments: { orderBy: { createdAt: 'asc' } } },
    });

    if (!branch) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy chi nhánh.',
      );
    }
    return branch;
  }

  // ───────────────────────── T5, T6, T7: Ghi Chi nhánh ─────────────────────────

  async createBranch(tenantId: string, dto: CreateBranchDto): Promise<Branch> {
    await this.assertBranchCodeAvailable(tenantId, dto.code);

    const created = await this.prisma.branch.create({
      data: {
        tenantId,
        name: dto.name,
        code: dto.code,
        address: dto.address,
        timezone: dto.timezone,
        currency: dto.currency,
        weeklyOffDays: dto.weeklyOffDays,
        coordinates: dto.coordinates
          ? {
              latitude: dto.coordinates.latitude,
              longitude: dto.coordinates.longitude,
            }
          : undefined,
        availabilityCutoffDay: dto.availabilityCutoffDay,
        availabilityCutoffTime: dto.availabilityCutoffTime,
      },
    });

    await this.auditService.record({
      tenantId,
      action: AuditAction.CREATE,
      targetTable: AUDIT_TABLES.BRANCHES,
      targetId: created.id,
      newValues: {
        code: created.code,
        name: created.name,
        timezone: created.timezone,
        currency: created.currency,
      },
    });

    return created;
  }

  async updateBranch(
    tenantId: string,
    branchId: string,
    dto: UpdateBranchDto,
  ): Promise<Branch> {
    const current = await this.getActiveBranchOrThrow(tenantId, branchId);

    if (dto.code !== undefined && dto.code !== current.code) {
      await this.assertBranchCodeAvailable(tenantId, dto.code, branchId);
    }

    const updated = await this.prisma.branch.update({
      where: { id: branchId },
      data: {
        name: dto.name,
        code: dto.code,
        address: dto.address,
        timezone: dto.timezone,
        currency: dto.currency,
        weeklyOffDays: dto.weeklyOffDays,
        coordinates: dto.coordinates
          ? {
              latitude: dto.coordinates.latitude,
              longitude: dto.coordinates.longitude,
            }
          : undefined,
        availabilityCutoffDay: dto.availabilityCutoffDay,
        availabilityCutoffTime: dto.availabilityCutoffTime,
      },
    });

    await this.auditService.record({
      tenantId,
      action: AuditAction.UPDATE,
      targetTable: AUDIT_TABLES.BRANCHES,
      targetId: updated.id,
      oldValues: {
        code: current.code,
        name: current.name,
        timezone: current.timezone,
        currency: current.currency,
        availabilityCutoffDay: current.availabilityCutoffDay,
        availabilityCutoffTime: current.availabilityCutoffTime,
      },
      newValues: {
        code: updated.code,
        name: updated.name,
        timezone: updated.timezone,
        currency: updated.currency,
        availabilityCutoffDay: updated.availabilityCutoffDay,
        availabilityCutoffTime: updated.availabilityCutoffTime,
      },
    });

    return updated;
  }

  async deleteBranch(tenantId: string, branchId: string): Promise<null> {
    await this.getActiveBranchOrThrow(tenantId, branchId);

    for (const guard of this.branchCloseGuards) {
      await guard(tenantId, branchId);
    }

    const closedAt = nowUtc();
    await this.prisma.branch.update({
      where: { id: branchId },
      data: { deletedAt: closedAt },
    });

    await this.auditService.record({
      tenantId,
      action: AuditAction.DELETE,
      targetTable: AUDIT_TABLES.BRANCHES,
      targetId: branchId,
      newValues: { deletedAt: closedAt },
    });

    return null;
  }

  // ───────────────────────── T8: Phòng ban ─────────────────────────

  async listDepartments(
    tenantId: string,
    branchId: string,
  ): Promise<Department[]> {
    await this.getActiveBranchOrThrow(tenantId, branchId);

    return this.prisma.department.findMany({
      where: { tenantId, branchId },
      orderBy: { createdAt: 'asc' },
    });
  }

  async createDepartment(
    tenantId: string,
    branchId: string,
    dto: CreateDepartmentDto,
  ): Promise<Department> {
    await this.getActiveBranchOrThrow(tenantId, branchId);

    const existing = await this.prisma.department.findFirst({
      where: { branchId, code: dto.code },
      select: { id: true },
    });
    if (existing) {
      throw new BusinessException(
        ErrorCode.ERR_CONFLICT,
        'Mã phòng ban đã tồn tại trong chi nhánh này.',
      );
    }

    const created = await this.prisma.department.create({
      data: {
        tenantId,
        branchId,
        name: dto.name,
        code: dto.code,
      },
    });

    await this.auditService.record({
      tenantId,
      action: AuditAction.CREATE,
      targetTable: AUDIT_TABLES.DEPARTMENTS,
      targetId: created.id,
      newValues: {
        branchId: created.branchId,
        code: created.code,
        name: created.name,
      },
    });

    return created;
  }

  async updateDepartment(
    tenantId: string,
    branchId: string,
    departmentId: string,
    dto: UpdateDepartmentDto,
  ): Promise<Department> {
    if (dto.name === undefined && dto.code === undefined) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Cần cung cấp ít nhất tên (name) hoặc mã phòng ban (code) để cập nhật.',
      );
    }

    await this.getActiveBranchOrThrow(tenantId, branchId);
    const current = await this.assertDepartmentInBranch(
      tenantId,
      branchId,
      departmentId,
    );

    if (dto.code !== undefined && dto.code !== current.code) {
      const conflict = await this.prisma.department.findFirst({
        where: {
          branchId,
          code: dto.code,
          id: { not: departmentId },
        },
        select: { id: true },
      });
      if (conflict) {
        throw new BusinessException(
          ErrorCode.ERR_CONFLICT,
          'Mã phòng ban đã tồn tại trong chi nhánh này.',
        );
      }
    }

    const updated = await this.prisma.department.update({
      where: { id: departmentId },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.code !== undefined ? { code: dto.code } : {}),
      },
    });

    await this.auditService.record({
      tenantId,
      action: AuditAction.UPDATE,
      targetTable: AUDIT_TABLES.DEPARTMENTS,
      targetId: updated.id,
      oldValues: {
        branchId: current.branchId,
        code: current.code,
        name: current.name,
      },
      newValues: {
        branchId: updated.branchId,
        code: updated.code,
        name: updated.name,
      },
    });

    return updated;
  }

  async deleteDepartment(
    tenantId: string,
    branchId: string,
    departmentId: string,
  ): Promise<null> {
    await this.getActiveBranchOrThrow(tenantId, branchId);
    const current = await this.assertDepartmentInBranch(
      tenantId,
      branchId,
      departmentId,
    );

    for (const guard of this.departmentDeleteGuards) {
      await guard(tenantId, branchId, departmentId);
    }

    await this.prisma.department.delete({
      where: { id: departmentId },
    });

    await this.auditService.record({
      tenantId,
      action: AuditAction.DELETE,
      targetTable: AUDIT_TABLES.DEPARTMENTS,
      targetId: departmentId,
      oldValues: {
        branchId: current.branchId,
        code: current.code,
        name: current.name,
      },
    });

    return null;
  }

  // ───────────────────────── T10: Quản lý Lịch Nghỉ lễ (Holiday) ─────────────────────────

  async listHolidays(
    tenantId: string,
    query: FilterHolidayDto,
  ): Promise<HolidayView[]> {
    if (query.branchId) {
      await this.getActiveBranchOrThrow(tenantId, query.branchId);
    }

    const andFilters: Prisma.HolidayWhereInput[] = [
      { OR: [{ tenantId }, { tenantId: null }] },
    ];

    if (query.branchId) {
      andFilters.push({
        OR: [{ branchId: query.branchId }, { branchId: null }],
      });
    }

    if (query.year !== undefined) {
      const yearStart = new Date(`${query.year}-01-01T00:00:00.000Z`);
      const yearEnd = new Date(`${query.year}-12-31T00:00:00.000Z`);
      andFilters.push({
        startDate: { lte: yearEnd },
        endDate: { gte: yearStart },
      });
    }

    const rows = await this.prisma.holiday.findMany({
      where: { AND: andFilters },
      orderBy: [{ startDate: 'asc' }, { createdAt: 'asc' }],
    });

    return rows.map((row) => this.toHolidayView(row));
  }

  async createHoliday(
    tenantId: string,
    dto: CreateHolidayDto,
  ): Promise<HolidayView> {
    const startDate = this.parseYmdDateOrThrow(dto.startDate, 'startDate');
    const endDate = this.parseYmdDateOrThrow(dto.endDate, 'endDate');

    if (endDate.getTime() < startDate.getTime()) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Ngày kết thúc nghỉ lễ (endDate) không được nhỏ hơn ngày bắt đầu (startDate).',
      );
    }

    const branchId = dto.branchId ?? null;
    if (branchId) {
      await this.getActiveBranchOrThrow(tenantId, branchId);
    }

    await this.assertHolidayRangeUnlocked({
      tenantId,
      branchId,
      startDate,
      endDate,
    });

    const created = await this.prisma.holiday.create({
      data: {
        tenantId,
        branchId,
        name: dto.name,
        startDate,
        endDate,
        isPaid: dto.isPaid ?? true,
        multiplierRate: dto.multiplierRate ?? 3.0,
      },
    });

    const view = this.toHolidayView(created);
    await this.auditService.record({
      tenantId,
      action: AuditAction.CREATE,
      targetTable: AUDIT_TABLES.HOLIDAYS,
      targetId: created.id,
      newValues: {
        name: view.name,
        branchId: view.branchId,
        startDate: view.startDate,
        endDate: view.endDate,
        isPaid: view.isPaid,
        multiplierRate: view.multiplierRate,
      },
    });

    return view;
  }

  async updateHoliday(
    tenantId: string,
    holidayId: string,
    dto: UpdateHolidayDto,
  ): Promise<HolidayView> {
    if (
      dto.name === undefined &&
      dto.startDate === undefined &&
      dto.endDate === undefined &&
      dto.branchId === undefined &&
      dto.isPaid === undefined &&
      dto.multiplierRate === undefined
    ) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Cần cung cấp ít nhất một thông tin ngày nghỉ lễ để cập nhật.',
      );
    }

    const current = await this.prisma.holiday.findFirst({
      where: { id: holidayId, tenantId },
    });
    if (!current) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy ngày nghỉ lễ của doanh nghiệp.',
      );
    }

    const nextStartDate = dto.startDate
      ? this.parseYmdDateOrThrow(dto.startDate, 'startDate')
      : current.startDate;
    const nextEndDate = dto.endDate
      ? this.parseYmdDateOrThrow(dto.endDate, 'endDate')
      : current.endDate;

    if (nextEndDate.getTime() < nextStartDate.getTime()) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Ngày kết thúc nghỉ lễ (endDate) không được nhỏ hơn ngày bắt đầu (startDate).',
      );
    }

    const nextBranchId =
      dto.branchId !== undefined ? dto.branchId : current.branchId;
    if (nextBranchId) {
      await this.getActiveBranchOrThrow(tenantId, nextBranchId);
    }

    await this.assertHolidayRangeUnlocked({
      tenantId,
      branchId: current.branchId,
      startDate: current.startDate,
      endDate: current.endDate,
    });
    await this.assertHolidayRangeUnlocked({
      tenantId,
      branchId: nextBranchId,
      startDate: nextStartDate,
      endDate: nextEndDate,
    });

    const beforeView = this.toHolidayView(current);

    const updated = await this.prisma.holiday.update({
      where: { id: holidayId },
      data: {
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        startDate: nextStartDate,
        endDate: nextEndDate,
        branchId: nextBranchId,
        ...(dto.isPaid !== undefined ? { isPaid: dto.isPaid } : {}),
        ...(dto.multiplierRate !== undefined
          ? { multiplierRate: dto.multiplierRate }
          : {}),
      },
    });

    const afterView = this.toHolidayView(updated);
    await this.auditService.record({
      tenantId,
      action: AuditAction.UPDATE,
      targetTable: AUDIT_TABLES.HOLIDAYS,
      targetId: updated.id,
      oldValues: {
        name: beforeView.name,
        branchId: beforeView.branchId,
        startDate: beforeView.startDate,
        endDate: beforeView.endDate,
        isPaid: beforeView.isPaid,
        multiplierRate: beforeView.multiplierRate,
      },
      newValues: {
        name: afterView.name,
        branchId: afterView.branchId,
        startDate: afterView.startDate,
        endDate: afterView.endDate,
        isPaid: afterView.isPaid,
        multiplierRate: afterView.multiplierRate,
      },
    });

    return afterView;
  }

  async deleteHoliday(tenantId: string, holidayId: string): Promise<null> {
    const current = await this.prisma.holiday.findFirst({
      where: { id: holidayId, tenantId },
    });
    if (!current) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy ngày nghỉ lễ của doanh nghiệp.',
      );
    }

    await this.assertHolidayRangeUnlocked({
      tenantId,
      branchId: current.branchId,
      startDate: current.startDate,
      endDate: current.endDate,
    });

    const beforeView = this.toHolidayView(current);

    await this.prisma.holiday.delete({
      where: { id: holidayId },
    });

    await this.auditService.record({
      tenantId,
      action: AuditAction.DELETE,
      targetTable: AUDIT_TABLES.HOLIDAYS,
      targetId: holidayId,
      oldValues: {
        name: beforeView.name,
        branchId: beforeView.branchId,
        startDate: beforeView.startDate,
        endDate: beforeView.endDate,
        isPaid: beforeView.isPaid,
        multiplierRate: beforeView.multiplierRate,
      },
    });

    return null;
  }

  // ───────────────────────── T9: API nội bộ cho phân hệ khác ─────────────────────────

  async getActiveBranchOrThrow(
    tenantId: string,
    branchId: string,
  ): Promise<Branch> {
    const branch = await this.prisma.branch.findFirst({
      where: { id: branchId, tenantId, deletedAt: null },
    });

    if (!branch) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy chi nhánh.',
      );
    }
    return branch;
  }

  async assertDepartmentInBranch(
    tenantId: string,
    branchId: string,
    departmentId: string,
  ): Promise<Department> {
    const department = await this.prisma.department.findFirst({
      where: { id: departmentId, tenantId, branchId },
    });

    if (!department) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Phòng ban không tồn tại trong chi nhánh này.',
      );
    }
    return department;
  }

  async findHolidayOnDate(
    tenantId: string,
    branchId: string,
    date: Date,
  ): Promise<Holiday | null> {
    return this.prisma.holiday.findFirst({
      where: {
        AND: [
          { OR: [{ tenantId }, { tenantId: null }] },
          { OR: [{ branchId }, { branchId: null }] },
          { startDate: { lte: date } },
          { endDate: { gte: date } },
        ],
      },
      orderBy: [{ branchId: 'desc' }, { startDate: 'desc' }],
    });
  }

  async listHolidaysInRange(
    tenantId: string,
    branchId: string,
    startDate: Date,
    endDate: Date,
  ): Promise<Holiday[]> {
    return this.prisma.holiday.findMany({
      where: {
        AND: [
          { OR: [{ tenantId }, { tenantId: null }] },
          { OR: [{ branchId }, { branchId: null }] },
          { startDate: { lte: endDate } },
          { endDate: { gte: startDate } },
        ],
      },
      orderBy: { startDate: 'asc' },
    });
  }

  // ───────────────────────── Helpers ─────────────────────────

  private async assertBranchCodeAvailable(
    tenantId: string,
    code: string,
    excludeBranchId?: string,
  ): Promise<void> {
    // Ràng buộc DB unique(tenant_id, code) tính cả chi nhánh đã xóa mềm
    const existing = await this.prisma.branch.findFirst({
      where: {
        tenantId,
        code,
        ...(excludeBranchId ? { id: { not: excludeBranchId } } : {}),
      },
      select: { id: true, deletedAt: true },
    });

    if (!existing) {
      return;
    }

    throw new BusinessException(
      ErrorCode.ERR_CONFLICT,
      existing.deletedAt
        ? 'Mã chi nhánh thuộc về một chi nhánh đã đóng cửa, vui lòng chọn mã khác.'
        : 'Mã chi nhánh đã tồn tại trong hệ thống.',
    );
  }

  private toSettingsView(
    settings: {
      faceMatchThreshold: Prisma.Decimal;
      maxFaceRetries: number;
      autoClockoutHours: number;
      updatedAt: Date;
    } | null,
  ): TenantSettingsView {
    if (!settings) {
      return {
        faceMatchThreshold: DEFAULT_FACE_MATCH_THRESHOLD,
        maxFaceRetries: DEFAULT_MAX_FACE_RETRIES,
        autoClockoutHours: DEFAULT_AUTO_CLOCKOUT_HOURS,
        updatedAt: null,
      };
    }

    return {
      faceMatchThreshold: Number(settings.faceMatchThreshold),
      maxFaceRetries: settings.maxFaceRetries,
      autoClockoutHours: settings.autoClockoutHours,
      updatedAt: settings.updatedAt,
    };
  }

  private toHolidayView(holiday: Holiday): HolidayView {
    return {
      id: holiday.id,
      tenantId: holiday.tenantId,
      branchId: holiday.branchId,
      name: holiday.name,
      startDate: holiday.startDate.toISOString().slice(0, 10),
      endDate: holiday.endDate.toISOString().slice(0, 10),
      isPaid: holiday.isPaid,
      multiplierRate: Number(holiday.multiplierRate),
      createdAt: holiday.createdAt,
    };
  }

  private parseYmdDateOrThrow(ymd: string, fieldLabel: string): Date {
    const parsed = new Date(`${ymd}T00:00:00.000Z`);
    if (
      Number.isNaN(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== ymd
    ) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        `Ngày ${fieldLabel} (${ymd}) không hợp lệ.`,
      );
    }
    return parsed;
  }

  private async assertHolidayRangeUnlocked(params: {
    tenantId: string;
    branchId: string | null;
    startDate: Date;
    endDate: Date;
  }): Promise<void> {
    for (const guard of this.holidayPeriodLockGuards) {
      await guard(params);
    }
  }
}
