import { Injectable, type OnModuleInit } from '@nestjs/common';
import {
  AuditAction,
  BranchRole,
  EmployeeStatus,
  PayBasis,
  Prisma,
  type Employee,
  type EmployeeCompensationHistory,
} from '@prisma/client';
import {
  BusinessException,
  ErrorCode,
} from '../../common/constants/error-codes.constant.js';
import type {
  AuthenticatedUser,
  BranchRoleAssignment,
} from '../../common/decorators/current-user.decorator.js';
import type { PaginatedResult } from '../../common/dto/api-response.dto.js';
import { PaginationMetaDto } from '../../common/dto/pagination-meta.dto.js';
import { nowUtc, toBranchTime } from '../../common/utils/date-time.util.js';
import { hashPassword } from '../../common/utils/hash.util.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { AUDIT_TABLES } from '../audit/dto/filter-audit-log.dto.js';
import { AuthService } from '../auth/auth.service.js';
import { TenantService } from '../tenant/tenant.service.js';
import type {
  ChangeEmployeeStatusDto,
  CreateEmployeeDto,
  EmployeeAccountDto,
  EmployeeRoleInputDto,
  TransferEmployeeDto,
  UpdateEmployeeAccountDto,
  UpdateEmployeeDto,
} from './dto/create-employee.dto.js';
import type { FilterEmployeeDto } from './dto/filter-employee.dto.js';
import type { UpdateCompensationDto } from './dto/update-compensation.dto.js';

export interface BranchSummaryRef {
  id: string;
  code: string;
  name: string;
}

export interface DepartmentSummaryRef {
  id: string;
  code: string;
  name: string;
}

export interface EmployeeSummaryView {
  id: string;
  employeeCode: string;
  fullName: string;
  status: EmployeeStatus;
  gender: string | null;
  dob: string | null;
  phone: string | null;
  employmentStartDate: string;
  terminationDate: string | null;
  branch: BranchSummaryRef;
  department: DepartmentSummaryRef | null;
  hasAccount: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface EmployeeAccountView {
  userId: string;
  email: string;
  hasPassword: boolean;
  hasGoogleLinked: boolean;
  branchRoles: BranchRoleAssignment[];
}

export interface CompensationView {
  id: string;
  branchId: string;
  contractType: string;
  payBasis: PayBasis;
  rate: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  createdAt: Date;
}

export interface EmployeeDetailView extends EmployeeSummaryView {
  account: EmployeeAccountView | null;
  currentCompensation: CompensationView | null;
}

export interface CompensationHistoryResponse {
  current: CompensationView | null;
  history: CompensationView[];
}

const ONE_DAY_MS = 86_400_000;

const ALLOWED_STATUS_TRANSITIONS: Record<EmployeeStatus, EmployeeStatus[]> = {
  [EmployeeStatus.probation]: [
    EmployeeStatus.active,
    EmployeeStatus.suspended,
    EmployeeStatus.terminated,
  ],
  [EmployeeStatus.active]: [
    EmployeeStatus.suspended,
    EmployeeStatus.terminated,
  ],
  [EmployeeStatus.suspended]: [
    EmployeeStatus.active,
    EmployeeStatus.terminated,
  ],
  [EmployeeStatus.terminated]: [],
};

export type CompensationPeriodLockGuard = (
  tenantId: string,
  branchId: string,
  period: string,
) => Promise<boolean>;

export type PayrollEligibleEmployee = Employee & {
  compensationHistory: EmployeeCompensationHistory[];
};

@Injectable()
export class EmployeeService implements OnModuleInit {
  private readonly compensationPeriodLockGuards: CompensationPeriodLockGuard[] =
    [];

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantService: TenantService,
    private readonly authService: AuthService,
    private readonly auditService: AuditService,
  ) {}

  onModuleInit(): void {
    this.tenantService.registerBranchCloseGuard(async (tenantId, branchId) => {
      const activeEmployees = await this.prisma.employee.count({
        where: {
          tenantId,
          branchId,
          deletedAt: null,
          status: { in: [EmployeeStatus.active, EmployeeStatus.probation] },
        },
      });
      if (activeEmployees > 0) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          'Không thể đóng chi nhánh khi vẫn còn nhân sự đang hoạt động. Vui lòng điều chuyển hoặc chấm dứt hợp đồng nhân sự trước.',
        );
      }
    });

    this.tenantService.registerDepartmentDeleteGuard(
      async (tenantId, branchId, departmentId) => {
        const assignedEmployees = await this.prisma.employee.count({
          where: {
            tenantId,
            branchId,
            departmentId,
            deletedAt: null,
          },
        });
        if (assignedEmployees > 0) {
          throw new BusinessException(
            ErrorCode.ERR_VALIDATION,
            'Không thể xóa phòng ban khi vẫn còn nhân sự trực thuộc. Vui lòng chuyển phòng ban cho nhân sự trước.',
          );
        }
      },
    );
  }

  registerCompensationPeriodLockGuard(
    guard: CompensationPeriodLockGuard,
  ): void {
    this.compensationPeriodLockGuards.push(guard);
  }

  // ───────────────────────── E1: Danh sách Nhân viên ─────────────────────────

  async listEmployees(
    tenantId: string,
    actor: AuthenticatedUser,
    query: FilterEmployeeDto,
  ): Promise<PaginatedResult<EmployeeSummaryView>> {
    const scope = this.resolveAccessibleBranchIds(actor, [
      BranchRole.owner,
      BranchRole.manager,
      BranchRole.accountant,
    ]);

    if (scope !== 'ALL') {
      if (scope.length === 0) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Bạn không có quyền xem danh sách nhân sự.',
        );
      }
      if (query.branchId && !scope.includes(query.branchId)) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Bạn không có quyền truy cập danh sách nhân sự của chi nhánh này.',
        );
      }
    }

    const search = query.search?.trim();
    const branchCondition: Prisma.EmployeeWhereInput['branchId'] =
      query.branchId
        ? query.branchId
        : scope === 'ALL'
          ? undefined
          : { in: scope };

    const where: Prisma.EmployeeWhereInput = {
      tenantId,
      deletedAt: null,
      ...(branchCondition ? { branchId: branchCondition } : {}),
      ...(query.departmentId ? { departmentId: query.departmentId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(search
        ? {
            OR: [
              { fullName: { contains: search, mode: 'insensitive' } },
              { employeeCode: { contains: search, mode: 'insensitive' } },
              { phone: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.employee.count({ where }),
      this.prisma.employee.findMany({
        where,
        orderBy: { employeeCode: 'asc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: {
          branch: { select: { id: true, code: true, name: true } },
          department: { select: { id: true, code: true, name: true } },
          user: { select: { id: true, deletedAt: true } },
        },
      }),
    ]);

    const items: EmployeeSummaryView[] = rows.map((row) => ({
      id: row.id,
      employeeCode: row.employeeCode,
      fullName: row.fullName,
      status: row.status,
      gender: row.gender,
      dob: this.formatYmdDate(row.dob),
      phone: row.phone,
      employmentStartDate: this.formatYmdDate(row.employmentStartDate)!,
      terminationDate: this.formatYmdDate(row.terminationDate),
      branch: row.branch,
      department: row.department,
      hasAccount: Boolean(row.user && row.user.deletedAt === null),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }));

    return {
      items,
      meta: PaginationMetaDto.create(total, query.page, query.limit),
    };
  }

  // ───────────────────────── E2: Xem chi tiết Hồ sơ ─────────────────────────

  async getEmployeeDetail(
    tenantId: string,
    actor: AuthenticatedUser,
    employeeId: string,
  ): Promise<EmployeeDetailView> {
    const row = await this.prisma.employee.findFirst({
      where: { id: employeeId, tenantId, deletedAt: null },
      include: {
        branch: {
          select: { id: true, code: true, name: true, timezone: true },
        },
        department: { select: { id: true, code: true, name: true } },
        user: {
          include: { branchRoles: true },
        },
      },
    });

    if (!row) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy hồ sơ nhân sự.',
      );
    }

    const isSelf = actor.employeeId === row.id;
    if (!isSelf) {
      this.assertEmployeeInBranchScope(actor, row.branchId, [
        BranchRole.owner,
        BranchRole.manager,
        BranchRole.accountant,
      ]);
    }

    let currentCompensation: CompensationView | null = null;
    if (this.canActorViewCompensation(actor, row.id, row.branchId)) {
      const todayDate = this.todayDateInTimezone(row.branch.timezone);
      const comp = await this.getCompensationAt(tenantId, row.id, todayDate);
      currentCompensation = comp ? this.toCompensationView(comp) : null;
    }

    const activeUser =
      row.user && row.user.deletedAt === null ? row.user : null;

    return {
      id: row.id,
      employeeCode: row.employeeCode,
      fullName: row.fullName,
      status: row.status,
      gender: row.gender,
      dob: this.formatYmdDate(row.dob),
      phone: row.phone,
      employmentStartDate: this.formatYmdDate(row.employmentStartDate)!,
      terminationDate: this.formatYmdDate(row.terminationDate),
      branch: {
        id: row.branch.id,
        code: row.branch.code,
        name: row.branch.name,
      },
      department: row.department,
      hasAccount: Boolean(activeUser),
      account: activeUser
        ? {
            userId: activeUser.id,
            email: activeUser.email,
            hasPassword: activeUser.passwordHash !== null,
            hasGoogleLinked: activeUser.googleSubject !== null,
            branchRoles: activeUser.branchRoles.map((r) => ({
              branchId: r.branchId,
              role: r.role,
            })),
          }
        : null,
      currentCompensation,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  // ───────────────────────── E3: Tạo Hồ sơ Nhân viên ─────────────────────────

  async createEmployee(
    tenantId: string,
    actor: AuthenticatedUser,
    dto: CreateEmployeeDto,
  ): Promise<EmployeeDetailView> {
    this.assertEmployeeInBranchScope(actor, dto.branchId, [
      BranchRole.owner,
      BranchRole.manager,
    ]);

    const branch = await this.tenantService.getActiveBranchOrThrow(
      tenantId,
      dto.branchId,
    );

    if (dto.departmentId) {
      await this.tenantService.assertDepartmentInBranch(
        tenantId,
        dto.branchId,
        dto.departmentId,
      );
    }

    const startDate = this.parseYmdDateOrThrow(
      dto.employmentStartDate,
      'employmentStartDate',
    );
    let dobDate: Date | undefined;
    if (dto.dob) {
      dobDate = this.parseYmdDateOrThrow(dto.dob, 'dob');
      const todayDate = this.todayDateInTimezone(branch.timezone);
      if (dobDate.getTime() >= todayDate.getTime()) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          'Ngày sinh (dob) phải nhỏ hơn ngày hiện tại.',
        );
      }
    }

    await this.assertEmployeeCodeAvailable(tenantId, dto.employeeCode);

    let normalizedRoles: BranchRoleAssignment[] = [];
    let passwordHash: string | null = null;

    if (dto.account) {
      normalizedRoles = await this.validateAccountRolesToGrant(
        tenantId,
        actor,
        dto.branchId,
        dto.account.roles,
      );
      await this.authService.assertEmailAvailable(dto.account.email);
      if (dto.account.password) {
        passwordHash = await hashPassword(dto.account.password);
      }
    }

    const createdEmployeeId = await this.prisma.$transaction(async (tx) => {
      const emp = await tx.employee.create({
        data: {
          tenantId,
          branchId: dto.branchId,
          departmentId: dto.departmentId,
          employeeCode: dto.employeeCode,
          fullName: dto.fullName,
          gender: dto.gender,
          dob: dobDate,
          phone: dto.phone,
          employmentStartDate: startDate,
          status: dto.status ?? EmployeeStatus.probation,
        },
      });

      if (dto.account) {
        await this.authService.createEmployeeUserInTx(tx, {
          tenantId,
          employeeId: emp.id,
          email: dto.account.email,
          phone: dto.phone,
          passwordHash,
          roles: normalizedRoles,
        });
      }

      return emp.id;
    });

    await this.auditService.record({
      tenantId,
      actorId: actor.userId,
      action: AuditAction.CREATE,
      targetTable: AUDIT_TABLES.EMPLOYEES,
      targetId: createdEmployeeId,
      newValues: {
        employeeCode: dto.employeeCode,
        fullName: dto.fullName,
        branchId: dto.branchId,
        departmentId: dto.departmentId ?? null,
        status: dto.status ?? EmployeeStatus.probation,
        employmentStartDate: dto.employmentStartDate,
        hasAccount: Boolean(dto.account),
      },
    });

    return this.getEmployeeDetail(tenantId, actor, createdEmployeeId);
  }

  // ───────────────────────── E4: Cập nhật Thông tin ─────────────────────────

  async updateEmployee(
    tenantId: string,
    actor: AuthenticatedUser,
    employeeId: string,
    dto: UpdateEmployeeDto,
  ): Promise<EmployeeDetailView> {
    const existing = await this.prisma.employee.findFirst({
      where: { id: employeeId, tenantId, deletedAt: null },
      include: { branch: { select: { timezone: true } } },
    });

    if (!existing) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy hồ sơ nhân sự.',
      );
    }

    this.assertEmployeeInBranchScope(actor, existing.branchId, [
      BranchRole.owner,
      BranchRole.manager,
    ]);

    if (existing.status === EmployeeStatus.terminated) {
      const hasDisallowedChanges =
        dto.employeeCode !== undefined ||
        dto.departmentId !== undefined ||
        dto.gender !== undefined ||
        dto.dob !== undefined ||
        dto.employmentStartDate !== undefined;

      if (hasDisallowedChanges) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          'Hồ sơ đã nghỉ việc chỉ được phép cập nhật họ tên hoặc số điện thoại liên hệ.',
        );
      }
    }

    if (
      dto.employeeCode !== undefined &&
      dto.employeeCode !== existing.employeeCode
    ) {
      await this.assertEmployeeCodeAvailable(
        tenantId,
        dto.employeeCode,
        existing.id,
      );
    }

    if (typeof dto.departmentId === 'string') {
      await this.tenantService.assertDepartmentInBranch(
        tenantId,
        existing.branchId,
        dto.departmentId,
      );
    }

    let dobDate: Date | null | undefined;
    if (dto.dob === null) {
      dobDate = null;
    } else if (typeof dto.dob === 'string') {
      dobDate = this.parseYmdDateOrThrow(dto.dob, 'dob');
      const todayDate = this.todayDateInTimezone(existing.branch.timezone);
      if (dobDate.getTime() >= todayDate.getTime()) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          'Ngày sinh (dob) phải nhỏ hơn ngày hiện tại.',
        );
      }
    }

    let startDate: Date | undefined;
    if (dto.employmentStartDate !== undefined) {
      startDate = this.parseYmdDateOrThrow(
        dto.employmentStartDate,
        'employmentStartDate',
      );
      if (
        existing.terminationDate &&
        startDate.getTime() > existing.terminationDate.getTime()
      ) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          'Ngày vào làm không được lớn hơn ngày nghỉ việc.',
        );
      }

      const earliestComp =
        await this.prisma.employeeCompensationHistory.findFirst({
          where: { employeeId: existing.id, tenantId },
          orderBy: { effectiveFrom: 'asc' },
          select: { effectiveFrom: true },
        });

      if (
        earliestComp &&
        startDate.getTime() > earliestComp.effectiveFrom.getTime()
      ) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          'Ngày vào làm không được lớn hơn ngày hiệu lực của bản ghi lương đầu tiên.',
        );
      }
    }

    const updatedEmp = await this.prisma.employee.update({
      where: { id: existing.id },
      data: {
        employeeCode: dto.employeeCode,
        fullName: dto.fullName,
        departmentId: dto.departmentId,
        gender: dto.gender,
        dob: dobDate,
        phone: dto.phone,
        employmentStartDate: startDate,
      },
    });

    await this.auditService.record({
      tenantId,
      actorId: actor.userId,
      action: AuditAction.UPDATE,
      targetTable: AUDIT_TABLES.EMPLOYEES,
      targetId: existing.id,
      oldValues: {
        employeeCode: existing.employeeCode,
        fullName: existing.fullName,
        departmentId: existing.departmentId,
        phone: existing.phone,
      },
      newValues: {
        employeeCode: updatedEmp.employeeCode,
        fullName: updatedEmp.fullName,
        departmentId: updatedEmp.departmentId,
        phone: updatedEmp.phone,
      },
    });

    return this.getEmployeeDetail(tenantId, actor, existing.id);
  }

  // ───────────────────────── E5: Thay đổi Trạng thái ─────────────────────────

  async changeStatus(
    tenantId: string,
    actor: AuthenticatedUser,
    employeeId: string,
    dto: ChangeEmployeeStatusDto,
  ): Promise<EmployeeDetailView> {
    this.assertNotSelfModification(actor, employeeId, 'trạng thái làm việc');

    const employee = await this.prisma.employee.findFirst({
      where: { id: employeeId, tenantId, deletedAt: null },
      include: { user: { select: { id: true, deletedAt: true } } },
    });

    if (!employee) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy hồ sơ nhân sự.',
      );
    }

    this.assertEmployeeInBranchScope(actor, employee.branchId, [
      BranchRole.owner,
      BranchRole.manager,
    ]);

    const allowedNext = ALLOWED_STATUS_TRANSITIONS[employee.status];
    if (!allowedNext.includes(dto.status)) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        `Không thể chuyển trạng thái nhân sự từ "${employee.status}" sang "${dto.status}".`,
      );
    }

    let terminationDate: Date | null = employee.terminationDate;

    if (dto.status === EmployeeStatus.terminated) {
      if (!dto.terminationDate) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          'Bắt buộc cung cấp ngày nghỉ việc (terminationDate) khi chuyển sang trạng thái terminated.',
        );
      }
      terminationDate = this.parseYmdDateOrThrow(
        dto.terminationDate,
        'terminationDate',
      );
      if (terminationDate.getTime() < employee.employmentStartDate.getTime()) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          'Ngày nghỉ việc không được nhỏ hơn ngày bắt đầu làm việc.',
        );
      }
    } else if (dto.terminationDate !== undefined) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Chỉ được gửi terminationDate khi chuyển sang trạng thái terminated.',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.employee.update({
        where: { id: employee.id },
        data: {
          status: dto.status,
          terminationDate,
        },
      });

      if (dto.status === EmployeeStatus.terminated && terminationDate) {
        const openComp = await tx.employeeCompensationHistory.findFirst({
          where: {
            employeeId: employee.id,
            tenantId,
            effectiveTo: null,
          },
        });

        if (openComp) {
          const closingDate =
            terminationDate.getTime() >= openComp.effectiveFrom.getTime()
              ? terminationDate
              : openComp.effectiveFrom;

          await tx.employeeCompensationHistory.update({
            where: { id: openComp.id },
            data: { effectiveTo: closingDate },
          });
        }
      }
    });

    if (
      (dto.status === EmployeeStatus.suspended ||
        dto.status === EmployeeStatus.terminated) &&
      employee.user &&
      employee.user.deletedAt === null
    ) {
      await this.authService.revokeAllSessions(employee.user.id, tenantId);
    }

    await this.auditService.record({
      tenantId,
      actorId: actor.userId,
      action: AuditAction.UPDATE,
      targetTable: AUDIT_TABLES.EMPLOYEES,
      targetId: employee.id,
      oldValues: {
        status: employee.status,
        terminationDate: this.formatYmdDate(employee.terminationDate),
      },
      newValues: {
        status: dto.status,
        terminationDate: this.formatYmdDate(terminationDate),
      },
    });

    return this.getEmployeeDetail(tenantId, actor, employee.id);
  }

  // ───────────────────────── E6: Lịch sử & Cập nhật Lương ─────────────────────────

  async listCompensations(
    tenantId: string,
    actor: AuthenticatedUser,
    employeeId: string,
  ): Promise<CompensationHistoryResponse> {
    const employee = await this.prisma.employee.findFirst({
      where: { id: employeeId, tenantId, deletedAt: null },
      include: { branch: { select: { timezone: true } } },
    });

    if (!employee) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy hồ sơ nhân sự.',
      );
    }

    if (!this.canActorViewCompensation(actor, employee.id, employee.branchId)) {
      throw new BusinessException(
        ErrorCode.ERR_FORBIDDEN_ROLE,
        'Bạn không có quyền xem thông tin lương của nhân sự này.',
      );
    }

    const rows = await this.prisma.employeeCompensationHistory.findMany({
      where: { employeeId: employee.id, tenantId },
      orderBy: { effectiveFrom: 'desc' },
    });

    const todayDate = this.todayDateInTimezone(employee.branch.timezone);
    const currentRow =
      rows.find(
        (r) =>
          r.effectiveFrom.getTime() <= todayDate.getTime() &&
          (r.effectiveTo === null ||
            r.effectiveTo.getTime() >= todayDate.getTime()),
      ) ?? null;

    return {
      current: currentRow ? this.toCompensationView(currentRow) : null,
      history: rows.map((r) => this.toCompensationView(r)),
    };
  }

  async addCompensation(
    tenantId: string,
    actor: AuthenticatedUser,
    employeeId: string,
    dto: UpdateCompensationDto,
  ): Promise<CompensationView> {
    this.assertNotSelfModification(actor, employeeId, 'mức lương');

    const effectiveFrom = this.parseYmdDateOrThrow(
      dto.effectiveFrom,
      'effectiveFrom',
    );

    const created = await this.prisma.withAdvisoryLock(
      `employee-comp:${employeeId}`,
      async (tx) => {
        const employee = await tx.employee.findFirst({
          where: { id: employeeId, tenantId, deletedAt: null },
        });

        if (!employee) {
          throw new BusinessException(
            ErrorCode.ERR_NOT_FOUND,
            'Không tìm thấy hồ sơ nhân sự.',
          );
        }

        this.assertEmployeeInBranchScope(actor, employee.branchId, [
          BranchRole.owner,
          BranchRole.accountant,
        ]);

        if (employee.status === EmployeeStatus.terminated) {
          throw new BusinessException(
            ErrorCode.ERR_EMPLOYEE_NOT_ACTIVE,
            'Không thể cập nhật lương cho nhân sự đã nghỉ việc.',
          );
        }

        if (effectiveFrom.getTime() < employee.employmentStartDate.getTime()) {
          throw new BusinessException(
            ErrorCode.ERR_VALIDATION,
            'Ngày hiệu lực lương (effectiveFrom) không được nhỏ hơn ngày vào làm của nhân sự.',
          );
        }

        const effectivePeriod = dto.effectiveFrom.slice(0, 7);
        for (const guard of this.compensationPeriodLockGuards) {
          if (await guard(tenantId, employee.branchId, effectivePeriod)) {
            throw new BusinessException(
              ErrorCode.ERR_PERIOD_LOCKED,
              `Kỳ lương ${effectivePeriod} của chi nhánh đã bị khóa sổ, không thể thêm mức lương lùi vào kỳ đã khóa.`,
            );
          }
        }

        const latest = await tx.employeeCompensationHistory.findFirst({
          where: { employeeId: employee.id, tenantId },
          orderBy: { effectiveFrom: 'desc' },
        });

        if (latest && effectiveFrom.getTime() <= latest.effectiveFrom.getTime()) {
          throw new BusinessException(
            ErrorCode.ERR_CONFLICT,
            `Ngày hiệu lực mới phải lớn hơn ngày hiệu lực gần nhất (${this.formatYmdDate(latest.effectiveFrom)}).`,
          );
        }

        await tx.employeeCompensationHistory.updateMany({
          where: {
            employeeId: employee.id,
            tenantId,
            effectiveTo: null,
          },
          data: {
            effectiveTo: new Date(effectiveFrom.getTime() - ONE_DAY_MS),
          },
        });

        return tx.employeeCompensationHistory.create({
          data: {
            tenantId,
            branchId: employee.branchId,
            employeeId: employee.id,
            contractType: dto.contractType,
            payBasis: dto.payBasis,
            rate: dto.rate,
            effectiveFrom,
            effectiveTo: null,
          },
        });
      },
    );

    await this.auditService.record({
      tenantId,
      actorId: actor.userId,
      action: AuditAction.CREATE,
      targetTable: AUDIT_TABLES.EMPLOYEE_COMPENSATIONS,
      targetId: created.id,
      newValues: {
        employeeId: created.employeeId,
        branchId: created.branchId,
        contractType: created.contractType,
        payBasis: created.payBasis,
        rate: Number(created.rate),
        effectiveFrom: this.formatYmdDate(created.effectiveFrom),
      },
    });

    return this.toCompensationView(created);
  }

  // ───────────────────────── E7: Tài khoản & Phân quyền ─────────────────────────

  async createAccount(
    tenantId: string,
    actor: AuthenticatedUser,
    employeeId: string,
    dto: EmployeeAccountDto,
  ): Promise<EmployeeDetailView> {
    const employee = await this.prisma.employee.findFirst({
      where: { id: employeeId, tenantId, deletedAt: null },
      include: { user: { select: { id: true } } },
    });

    if (!employee) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy hồ sơ nhân sự.',
      );
    }

    this.assertEmployeeInBranchScope(actor, employee.branchId, [
      BranchRole.owner,
      BranchRole.manager,
    ]);

    if (
      employee.status !== EmployeeStatus.active &&
      employee.status !== EmployeeStatus.probation
    ) {
      throw new BusinessException(
        ErrorCode.ERR_EMPLOYEE_NOT_ACTIVE,
        'Chỉ cấp tài khoản cho nhân sự đang hoạt động hoặc thử việc.',
      );
    }

    if (employee.user) {
      throw new BusinessException(
        ErrorCode.ERR_CONFLICT,
        'Nhân sự này đã được liên kết với một tài khoản đăng nhập.',
      );
    }

    const normalizedRoles = await this.validateAccountRolesToGrant(
      tenantId,
      actor,
      employee.branchId,
      dto.roles,
    );

    await this.authService.assertEmailAvailable(dto.email);
    const passwordHash = dto.password ? await hashPassword(dto.password) : null;

    const createdUserId = await this.prisma.$transaction(async (tx) =>
      this.authService.createEmployeeUserInTx(tx, {
        tenantId,
        employeeId: employee.id,
        email: dto.email,
        phone: employee.phone,
        passwordHash,
        roles: normalizedRoles,
      }),
    );

    await this.auditService.record({
      tenantId,
      actorId: actor.userId,
      action: AuditAction.CREATE,
      targetTable: AUDIT_TABLES.USERS,
      targetId: createdUserId,
      newValues: {
        employeeId: employee.id,
        email: dto.email,
        roles: normalizedRoles,
      },
    });

    return this.getEmployeeDetail(tenantId, actor, employee.id);
  }

  async updateAccount(
    tenantId: string,
    actor: AuthenticatedUser,
    employeeId: string,
    dto: UpdateEmployeeAccountDto,
  ): Promise<EmployeeDetailView> {
    if (dto.password === undefined && dto.roles === undefined) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Cần cung cấp mật khẩu mới (password) hoặc danh sách vai trò (roles) để cập nhật.',
      );
    }

    this.assertNotSelfModification(actor, employeeId, 'tài khoản và vai trò');

    const employee = await this.prisma.employee.findFirst({
      where: { id: employeeId, tenantId, deletedAt: null },
      include: {
        user: {
          include: { branchRoles: true },
        },
      },
    });

    if (!employee) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy hồ sơ nhân sự.',
      );
    }

    this.assertEmployeeInBranchScope(actor, employee.branchId, [
      BranchRole.owner,
      BranchRole.manager,
    ]);

    const targetUser =
      employee.user && employee.user.deletedAt === null ? employee.user : null;
    if (!targetUser) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Nhân sự này chưa được cấp tài khoản đăng nhập.',
      );
    }

    const isActorOwner = actor.branchRoles.some(
      (r) => r.role === BranchRole.owner,
    );

    // Manager chỉ được sửa tài khoản đang có duy nhất vai trò staff tại chi nhánh của mình
    if (!isActorOwner) {
      const targetOnlyLocalStaff = targetUser.branchRoles.every(
        (r) =>
          r.role === BranchRole.staff && r.branchId === employee.branchId,
      );
      if (!targetOnlyLocalStaff) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Quản lý chi nhánh không được phép chỉnh sửa tài khoản cấp quản trị hoặc kế toán.',
        );
      }
    }

    const normalizedRoles = dto.roles
      ? await this.validateAccountRolesToGrant(
          tenantId,
          actor,
          employee.branchId,
          dto.roles,
        )
      : undefined;

    const passwordHash = dto.password
      ? await hashPassword(dto.password)
      : undefined;

    await this.prisma.$transaction(async (tx) => {
      await this.authService.updateEmployeeUserInTx(tx, {
        userId: targetUser.id,
        passwordHash,
        roles: normalizedRoles,
      });
    });

    await this.authService.revokeAllSessions(targetUser.id, tenantId);

    await this.auditService.record({
      tenantId,
      actorId: actor.userId,
      action: AuditAction.UPDATE,
      targetTable: AUDIT_TABLES.USERS,
      targetId: targetUser.id,
      oldValues: {
        employeeId: employee.id,
        roles: targetUser.branchRoles.map((r) => ({
          branchId: r.branchId,
          role: r.role,
        })),
      },
      newValues: {
        employeeId: employee.id,
        ...(normalizedRoles !== undefined ? { roles: normalizedRoles } : {}),
        passwordChanged: passwordHash !== undefined,
      },
    });

    return this.getEmployeeDetail(tenantId, actor, employee.id);
  }

  // ───────────────────────── E8: Điều chuyển Chi nhánh ─────────────────────────

  async transferBranch(
    tenantId: string,
    actor: AuthenticatedUser,
    employeeId: string,
    dto: TransferEmployeeDto,
  ): Promise<EmployeeDetailView> {
    const employee = await this.prisma.employee.findFirst({
      where: { id: employeeId, tenantId, deletedAt: null },
      include: {
        user: {
          include: { branchRoles: true },
        },
      },
    });

    if (!employee) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy hồ sơ nhân sự.',
      );
    }

    if (employee.status === EmployeeStatus.terminated) {
      throw new BusinessException(
        ErrorCode.ERR_EMPLOYEE_NOT_ACTIVE,
        'Không thể điều chuyển nhân sự đã nghỉ việc.',
      );
    }

    if (dto.toBranchId === employee.branchId) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Chi nhánh đích trùng với chi nhánh hiện tại của nhân sự.',
      );
    }

    await this.tenantService.getActiveBranchOrThrow(tenantId, dto.toBranchId);

    if (typeof dto.departmentId === 'string') {
      await this.tenantService.assertDepartmentInBranch(
        tenantId,
        dto.toBranchId,
        dto.departmentId,
      );
    }

    const effectiveDate = this.parseYmdDateOrThrow(
      dto.effectiveDate,
      'effectiveDate',
    );
    if (effectiveDate.getTime() < employee.employmentStartDate.getTime()) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Ngày điều chuyển không được nhỏ hơn ngày vào làm của nhân sự.',
      );
    }

    const activeUser =
      employee.user && employee.user.deletedAt === null ? employee.user : null;

    await this.prisma.$transaction(async (tx) => {
      await tx.employee.update({
        where: { id: employee.id },
        data: {
          branchId: dto.toBranchId,
          departmentId: dto.departmentId ?? null,
        },
      });

      if (activeUser) {
        await this.authService.rebindStaffRoleOnBranchTransferInTx(tx, {
          userId: activeUser.id,
          existingRoles: activeUser.branchRoles.map((r) => ({
            branchId: r.branchId,
            role: r.role,
          })),
          fromBranchId: employee.branchId,
          toBranchId: dto.toBranchId,
        });
      }

      const openComp = await tx.employeeCompensationHistory.findFirst({
        where: {
          employeeId: employee.id,
          tenantId,
          effectiveTo: null,
        },
      });

      if (openComp) {
        if (effectiveDate.getTime() > openComp.effectiveFrom.getTime()) {
          await tx.employeeCompensationHistory.update({
            where: { id: openComp.id },
            data: {
              effectiveTo: new Date(effectiveDate.getTime() - ONE_DAY_MS),
            },
          });

          await tx.employeeCompensationHistory.create({
            data: {
              tenantId,
              branchId: dto.toBranchId,
              employeeId: employee.id,
              contractType: openComp.contractType,
              payBasis: openComp.payBasis,
              rate: openComp.rate,
              effectiveFrom: effectiveDate,
              effectiveTo: null,
            },
          });
        } else {
          await tx.employeeCompensationHistory.update({
            where: { id: openComp.id },
            data: { branchId: dto.toBranchId },
          });
        }
      }
    });

    if (activeUser) {
      await this.authService.revokeAllSessions(activeUser.id, tenantId);
    }

    await this.auditService.record({
      tenantId,
      actorId: actor.userId,
      action: AuditAction.UPDATE,
      targetTable: AUDIT_TABLES.EMPLOYEES,
      targetId: employee.id,
      oldValues: {
        branchId: employee.branchId,
        departmentId: employee.departmentId,
      },
      newValues: {
        branchId: dto.toBranchId,
        departmentId: dto.departmentId ?? null,
        effectiveDate: dto.effectiveDate,
      },
    });

    return this.getEmployeeDetail(tenantId, actor, employee.id);
  }

  // ───────────────────────── E9: Lưu trữ (Xóa mềm) Hồ sơ ─────────────────────────

  async archiveEmployee(tenantId: string, employeeId: string): Promise<null> {
    const employee = await this.prisma.employee.findFirst({
      where: { id: employeeId, tenantId, deletedAt: null },
      include: { user: { select: { id: true, deletedAt: true } } },
    });

    if (!employee) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy hồ sơ nhân sự.',
      );
    }

    if (employee.status !== EmployeeStatus.terminated) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Chỉ lưu trữ được hồ sơ của nhân sự đã nghỉ việc (status = terminated).',
      );
    }

    const archivedAt = nowUtc();
    const activeUserId =
      employee.user && employee.user.deletedAt === null
        ? employee.user.id
        : null;

    await this.prisma.$transaction(async (tx) => {
      await tx.employee.update({
        where: { id: employee.id },
        data: { deletedAt: archivedAt },
      });

      if (activeUserId) {
        await this.authService.softDeleteUserInTx(tx, activeUserId, archivedAt);
      }
    });

    if (activeUserId) {
      await this.authService.revokeAllSessions(activeUserId, tenantId);
    }

    await this.auditService.record({
      tenantId,
      action: AuditAction.DELETE,
      targetTable: AUDIT_TABLES.EMPLOYEES,
      targetId: employee.id,
      newValues: {
        employeeCode: employee.employeeCode,
        deletedAt: archivedAt,
      },
    });

    return null;
  }

  // ───────────────────────── E10: API Nội bộ cho Phân hệ khác ─────────────────────────

  async getActiveEmployeeOrThrow(
    tenantId: string,
    employeeId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<Employee> {
    const client = tx ?? this.prisma;
    const employee = await client.employee.findFirst({
      where: { id: employeeId, tenantId, deletedAt: null },
    });

    if (!employee) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy hồ sơ nhân sự.',
      );
    }

    if (
      employee.status !== EmployeeStatus.active &&
      employee.status !== EmployeeStatus.probation
    ) {
      throw new BusinessException(
        ErrorCode.ERR_EMPLOYEE_NOT_ACTIVE,
        'Nhân viên đang bị đình chỉ hoặc đã nghỉ việc.',
      );
    }

    return employee;
  }

  async getEmployeeOrThrow(
    tenantId: string,
    employeeId: string,
  ): Promise<Employee> {
    const employee = await this.prisma.employee.findFirst({
      where: { id: employeeId, tenantId, deletedAt: null },
    });

    if (!employee) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy hồ sơ nhân sự.',
      );
    }

    return employee;
  }

  async listActiveEmployeesByBranch(
    tenantId: string,
    branchId: string,
  ): Promise<Employee[]> {
    return this.prisma.employee.findMany({
      where: {
        tenantId,
        branchId,
        deletedAt: null,
        status: { in: [EmployeeStatus.active, EmployeeStatus.probation] },
      },
      orderBy: { employeeCode: 'asc' },
    });
  }

  async listEmployeesPaginatedForInternal(params: {
    tenantId: string;
    branchScope: 'ALL' | string[];
    branchId?: string;
    employeeId?: string;
    search?: string;
    page: number;
    limit: number;
  }): Promise<{ total: number; employees: Employee[] }> {
    const search = params.search?.trim();
    const where: Prisma.EmployeeWhereInput = {
      tenantId: params.tenantId,
      deletedAt: null,
      ...(params.employeeId ? { id: params.employeeId } : {}),
      ...(params.branchId
        ? { branchId: params.branchId }
        : params.branchScope === 'ALL'
          ? {}
          : { branchId: { in: params.branchScope } }),
      ...(search
        ? {
            OR: [
              { employeeCode: { contains: search, mode: 'insensitive' } },
              { fullName: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [total, employees] = await this.prisma.$transaction([
      this.prisma.employee.count({ where }),
      this.prisma.employee.findMany({
        where,
        orderBy: { employeeCode: 'asc' },
        skip: (params.page - 1) * params.limit,
        take: params.limit,
      }),
    ]);

    return { total, employees };
  }

  async listPayrollEligibleEmployeesForBranchPeriod(params: {
    tenantId: string;
    branchId: string;
    periodStart: Date;
    periodEnd: Date;
  }): Promise<PayrollEligibleEmployee[]> {
    const branchCompOverlapFilter: Prisma.EmployeeCompensationHistoryWhereInput =
      {
        tenantId: params.tenantId,
        branchId: params.branchId,
        effectiveFrom: { lte: params.periodEnd },
        OR: [
          { effectiveTo: null },
          { effectiveTo: { gte: params.periodStart } },
        ],
      };

    return this.prisma.employee.findMany({
      where: {
        tenantId: params.tenantId,
        deletedAt: null,
        employmentStartDate: { lte: params.periodEnd },
        AND: [
          {
            OR: [
              { terminationDate: null },
              { terminationDate: { gte: params.periodStart } },
            ],
          },
          {
            OR: [
              { compensationHistory: { some: branchCompOverlapFilter } },
              { branchId: params.branchId },
            ],
          },
        ],
      },
      include: {
        compensationHistory: {
          where: branchCompOverlapFilter,
          orderBy: { effectiveFrom: 'asc' },
        },
      },
      orderBy: { employeeCode: 'asc' },
    });
  }

  async findActiveEmployeeForFallback(
    tenantId: string,
    identifier: { employeeId?: string; employeeCode?: string },
  ): Promise<Employee | null> {
    if (!identifier.employeeId && !identifier.employeeCode) {
      return null;
    }

    return this.prisma.employee.findFirst({
      where: {
        tenantId,
        deletedAt: null,
        status: { in: [EmployeeStatus.active, EmployeeStatus.probation] },
        ...(identifier.employeeId
          ? { id: identifier.employeeId }
          : { employeeCode: identifier.employeeCode?.trim().toUpperCase() }),
      },
    });
  }

  async getCompensationAt(
    tenantId: string,
    employeeId: string,
    targetDate: Date,
  ): Promise<EmployeeCompensationHistory | null> {
    const normalizedDate = this.parseYmdDateOrThrow(
      this.formatYmdDate(targetDate)!,
      'targetDate',
    );

    return this.prisma.employeeCompensationHistory.findFirst({
      where: {
        tenantId,
        employeeId,
        effectiveFrom: { lte: normalizedDate },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: normalizedDate } }],
      },
      orderBy: { effectiveFrom: 'desc' },
    });
  }

  resolveAccessibleBranchIds(
    actor: AuthenticatedUser,
    allowedRoles: BranchRole[],
  ): 'ALL' | string[] {
    const isOwner = actor.branchRoles.some((r) => r.role === BranchRole.owner);
    if (isOwner) {
      return 'ALL';
    }

    const hasGlobalAllowedRole = actor.branchRoles.some(
      (r) => allowedRoles.includes(r.role) && r.branchId === null,
    );
    if (hasGlobalAllowedRole) {
      return 'ALL';
    }

    const branchIds = new Set<string>();
    for (const assignment of actor.branchRoles) {
      if (allowedRoles.includes(assignment.role) && assignment.branchId) {
        branchIds.add(assignment.branchId);
      }
    }
    return [...branchIds];
  }

  assertEmployeeInBranchScope(
    actor: AuthenticatedUser,
    employeeBranchId: string,
    allowedRoles: BranchRole[],
  ): void {
    const scope = this.resolveAccessibleBranchIds(actor, allowedRoles);
    if (scope === 'ALL' || scope.includes(employeeBranchId)) {
      return;
    }

    throw new BusinessException(
      ErrorCode.ERR_FORBIDDEN_ROLE,
      'Bạn không có quyền thao tác trên nhân sự thuộc chi nhánh này.',
    );
  }

  // ───────────────────────── Private Helpers ─────────────────────────

  private canActorViewCompensation(
    actor: AuthenticatedUser,
    employeeId: string,
    employeeBranchId: string,
  ): boolean {
    if (actor.employeeId === employeeId) {
      return true;
    }

    const scope = this.resolveAccessibleBranchIds(actor, [
      BranchRole.owner,
      BranchRole.accountant,
    ]);
    return scope === 'ALL' || scope.includes(employeeBranchId);
  }

  private assertNotSelfModification(
    actor: AuthenticatedUser,
    targetEmployeeId: string,
    actionLabel: string,
  ): void {
    if (actor.employeeId && actor.employeeId === targetEmployeeId) {
      throw new BusinessException(
        ErrorCode.ERR_FORBIDDEN_ROLE,
        `Bạn không được phép tự thay đổi ${actionLabel} của chính mình.`,
      );
    }
  }

  private async validateAccountRolesToGrant(
    tenantId: string,
    actor: AuthenticatedUser,
    employeeBranchId: string,
    roles: EmployeeRoleInputDto[],
  ): Promise<BranchRoleAssignment[]> {
    const isActorOwner = actor.branchRoles.some(
      (r) => r.role === BranchRole.owner,
    );

    const seenKeys = new Set<string>();
    const validated: BranchRoleAssignment[] = [];

    for (const item of roles) {
      const normalizedBranchId = item.branchId ?? null;
      const dedupeKey = `${normalizedBranchId ?? 'GLOBAL'}:${item.role}`;

      if (seenKeys.has(dedupeKey)) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          `Danh sách vai trò bị trùng lặp (${item.role}).`,
        );
      }
      seenKeys.add(dedupeKey);

      if (item.role === BranchRole.owner) {
        if (!isActorOwner) {
          throw new BusinessException(
            ErrorCode.ERR_FORBIDDEN_ROLE,
            'Chỉ owner mới được phép cấp vai trò owner.',
          );
        }
        if (normalizedBranchId !== null) {
          throw new BusinessException(
            ErrorCode.ERR_VALIDATION,
            'Vai trò owner bắt buộc có branchId là null (quyền toàn công ty).',
          );
        }
      } else if (
        item.role === BranchRole.manager ||
        item.role === BranchRole.accountant
      ) {
        if (!isActorOwner) {
          throw new BusinessException(
            ErrorCode.ERR_FORBIDDEN_ROLE,
            'Chỉ owner mới được phép cấp vai trò quản lý hoặc kế toán.',
          );
        }
        if (!normalizedBranchId) {
          throw new BusinessException(
            ErrorCode.ERR_VALIDATION,
            `Vai trò ${item.role} bắt buộc chỉ định rõ branchId.`,
          );
        }
        await this.tenantService.getActiveBranchOrThrow(
          tenantId,
          normalizedBranchId,
        );
      } else if (item.role === BranchRole.staff) {
        if (normalizedBranchId !== employeeBranchId) {
          throw new BusinessException(
            ErrorCode.ERR_VALIDATION,
            'Vai trò staff bắt buộc gắn với đúng chi nhánh trực thuộc của nhân sự.',
          );
        }
        if (!isActorOwner) {
          this.assertEmployeeInBranchScope(actor, employeeBranchId, [
            BranchRole.manager,
          ]);
        }
      }

      validated.push({
        branchId: normalizedBranchId,
        role: item.role,
      });
    }

    return validated;
  }

  private async assertEmployeeCodeAvailable(
    tenantId: string,
    employeeCode: string,
    excludeEmployeeId?: string,
  ): Promise<void> {
    const existing = await this.prisma.employee.findFirst({
      where: {
        tenantId,
        employeeCode,
        ...(excludeEmployeeId ? { id: { not: excludeEmployeeId } } : {}),
      },
      select: { id: true, deletedAt: true },
    });

    if (!existing) {
      return;
    }

    throw new BusinessException(
      ErrorCode.ERR_CONFLICT,
      existing.deletedAt
        ? 'Mã nhân viên thuộc về một hồ sơ đã lưu trữ, vui lòng chọn mã khác.'
        : 'Mã nhân viên đã tồn tại trong hệ thống.',
    );
  }

  private parseYmdDateOrThrow(ymd: string, fieldLabel: string): Date {
    const parsed = new Date(`${ymd}T00:00:00.000Z`);
    if (
      Number.isNaN(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== ymd
    ) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        `Giá trị ngày tháng của ${fieldLabel} (${ymd}) không tồn tại trên lịch.`,
      );
    }
    return parsed;
  }

  private formatYmdDate(date: Date | null): string | null {
    return date ? date.toISOString().slice(0, 10) : null;
  }

  private todayDateInTimezone(timezone?: string): Date {
    const ymd = toBranchTime(nowUtc(), timezone).format('YYYY-MM-DD');
    return new Date(`${ymd}T00:00:00.000Z`);
  }

  private toCompensationView(
    comp: EmployeeCompensationHistory,
  ): CompensationView {
    return {
      id: comp.id,
      branchId: comp.branchId,
      contractType: comp.contractType,
      payBasis: comp.payBasis,
      rate: comp.rate.toFixed(2),
      effectiveFrom: this.formatYmdDate(comp.effectiveFrom)!,
      effectiveTo: this.formatYmdDate(comp.effectiveTo),
      createdAt: comp.createdAt,
    };
  }
}
