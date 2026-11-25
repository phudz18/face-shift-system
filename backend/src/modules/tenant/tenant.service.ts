import { Injectable } from '@nestjs/common';
import {
  EmployeeStatus,
  Prisma,
  type Branch,
  type Department,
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
import type { CreateBranchDto, UpdateBranchDto } from './dto/create-branch.dto.js';
import type { CreateDepartmentDto } from './dto/create-department.dto.js';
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

export type BranchWithDepartments = Branch & { departments: Department[] };

@Injectable()
export class TenantService {
  constructor(private readonly prisma: PrismaService) {}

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
      select: { id: true },
    });
    if (!tenant) {
      throw new BusinessException(
        ErrorCode.ERR_TENANT_NOT_FOUND,
        'Không tìm thấy thông tin tổ chức.',
      );
    }

    await this.prisma.tenantSettings.upsert({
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

    return this.getSettings(tenantId);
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

    return this.prisma.branch.create({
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

    return this.prisma.branch.update({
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
  }

  async deleteBranch(tenantId: string, branchId: string): Promise<null> {
    await this.getActiveBranchOrThrow(tenantId, branchId);

    const [activeEmployees, activeKiosks] = await Promise.all([
      this.prisma.employee.count({
        where: {
          tenantId,
          branchId,
          deletedAt: null,
          status: { in: [EmployeeStatus.active, EmployeeStatus.probation] },
        },
      }),
      this.prisma.kiosk.count({
        where: { tenantId, branchId, deletedAt: null },
      }),
    ]);

    if (activeEmployees > 0) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Không thể đóng chi nhánh khi vẫn còn nhân sự đang hoạt động. Vui lòng điều chuyển hoặc chấm dứt hợp đồng nhân sự trước.',
      );
    }

    if (activeKiosks > 0) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Không thể đóng chi nhánh khi vẫn còn thiết bị Kiosk đang được ghép đôi. Vui lòng gỡ thiết bị trước.',
      );
    }

    await this.prisma.branch.update({
      where: { id: branchId },
      data: { deletedAt: nowUtc() },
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

    return this.prisma.department.create({
      data: {
        tenantId,
        branchId,
        name: dto.name,
        code: dto.code,
      },
    });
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
}
