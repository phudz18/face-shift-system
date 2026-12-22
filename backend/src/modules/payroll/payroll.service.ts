import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import {
  AttendanceSummaryStatus,
  AuditAction,
  BranchRole,
  LeaveCategory,
  PayBasis,
  PayrollItemType,
  PayrollStatus,
  Prisma,
  type Branch,
  type EmployeeCompensationHistory,
  type Holiday,
  type LeaveRequest,
  type PayrollLineItem,
  type PayrollPolicy,
  type PayrollRecord,
} from '@prisma/client';
import type { Job, Queue } from 'bullmq';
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
import {
  JOB_NAMES,
  QUEUE_NAMES,
} from '../../core/queue/queue.constant.js';
import {
  AttendanceSummaryService,
  type DailyAttendanceSummaryView,
} from '../attendance/attendance-summary.service.js';
import { AuditService } from '../audit/audit.service.js';
import { AUDIT_TABLES } from '../audit/dto/filter-audit-log.dto.js';
import {
  EmployeeService,
  type PayrollEligibleEmployee,
} from '../employee/employee.service.js';
import { LeaveService } from '../leave/leave.service.js';
import { NOTIFICATION_TYPES } from '../notification/dto/filter-notification.dto.js';
import { NotificationService } from '../notification/notification.service.js';
import { TenantService } from '../tenant/tenant.service.js';
import type { AddPayrollLineItemDto } from './dto/add-line-item.dto.js';
import {
  PAYROLL_POLICY_TYPES,
  type CreatePayrollPolicyDto,
  type FilterPayrollRecordDto,
  type GeneratePayrollDto,
  type PayrollPeriodActionDto,
  type PayrollPolicyType,
  type ReviewPayrollPeriodDto,
} from './dto/generate-payroll.dto.js';

dayjs.extend(utc);
dayjs.extend(timezone);

const ONE_DAY_MS = 86_400_000;
const MANUAL_NOTE_PREFIX = '[MANUAL] ';
const AUTO_NOTE_PREFIX = '[AUTO] ';
const PART_TIME_TAX_THRESHOLD = 2_000_000;

export type EffectivePayrollPolicies = Record<PayrollPolicyType, number>;

const DEFAULT_PAYROLL_POLICIES: EffectivePayrollPolicies = {
  standard_daily_hours: 8,
  standard_monthly_days: 26,
  overtime_multiplier: 1.5,
  late_penalty_per_minute: 0,
  social_insurance_rate: 0,
  personal_deduction_amount: 11_000_000,
  flat_tax_rate: 0,
};

export interface CalculateMonthlyPayrollJobData {
  tenantId: string;
  branchId: string;
  period: string;
  actorUserId: string;
  resetManualItems: boolean;
}

export interface PayrollPolicyView {
  id: string;
  tenantId: string;
  type: string;
  rate: number;
  effectiveFrom: string;
  effectiveTo: string | null;
  createdAt: Date;
}

export interface PayrollPoliciesOverview {
  effectivePolicies: EffectivePayrollPolicies;
  history: PayrollPolicyView[];
}

export interface PayrollLineItemView {
  id: string;
  itemType: PayrollItemType;
  amount: number;
  isManual: boolean;
  note: string | null;
}

export interface PayrollRecordView {
  id: string;
  tenantId: string;
  branchId: string;
  employeeId: string;
  period: string;
  status: PayrollStatus;
  grossAmount: number;
  socialInsuranceAmount: number;
  taxAmount: number;
  totalDeductions: number;
  netAmount: number;
  currency: string;
  createdBy: string;
  reviewedBy: string | null;
  lockedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  employee?: {
    id: string;
    employeeCode: string;
    fullName: string;
    departmentId: string | null;
  };
}

export interface PayrollRecordDetailView extends PayrollRecordView {
  lineItems: PayrollLineItemView[];
}

export interface GeneratePayrollResultView {
  branchId: string;
  period: string;
  queued: boolean;
  jobId?: string;
  generatedCount: number;
  skippedCount: number;
  totalGrossAmount: number;
  totalNetAmount: number;
  currency: string;
  warnings: string[];
  records: PayrollRecordView[];
}

export interface PayrollPeriodTransitionResult {
  branchId: string;
  period: string;
  status: PayrollStatus;
  affectedRecords: number;
  lockedLeavesCount?: number;
}

interface ProposedLineItem {
  itemType: PayrollItemType;
  amount: number;
  note: string;
}

@Injectable()
export class PayrollService implements OnModuleInit {
  private readonly logger = new Logger(PayrollService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantService: TenantService,
    private readonly employeeService: EmployeeService,
    private readonly attendanceSummaryService: AttendanceSummaryService,
    private readonly leaveService: LeaveService,
    private readonly notificationService: NotificationService,
    private readonly auditService: AuditService,
    @InjectQueue(QUEUE_NAMES.PAYROLL)
    private readonly payrollQueue: Queue<CalculateMonthlyPayrollJobData>,
  ) {}

  // ───────────────────────── P6: Đăng ký Hook Khóa Sổ Liên Phân Hệ ─────────────────────────

  onModuleInit(): void {
    const checkLocked = async (
      tenantId: string,
      branchId: string,
      period: string,
    ): Promise<boolean> =>
      this.hasLockedPayrollInPeriod(tenantId, branchId, period);

    this.attendanceSummaryService.registerPeriodUnlockGuard(checkLocked);
    this.employeeService.registerCompensationPeriodLockGuard(checkLocked);
    this.tenantService.registerHolidayPeriodLockGuard(
      async ({ tenantId, branchId, startDate, endDate }) => {
        const periods = new Set<string>();
        let cursor = new Date(
          Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), 1),
        );
        const endMonth = new Date(
          Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth(), 1),
        );
        while (cursor.getTime() <= endMonth.getTime()) {
          periods.add(cursor.toISOString().slice(0, 7));
          cursor = new Date(
            Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1),
          );
        }

        const locked = await this.prisma.payrollRecord.findFirst({
          where: {
            tenantId,
            ...(branchId ? { branchId } : {}),
            period: { in: [...periods] },
            status: PayrollStatus.locked,
          },
          select: { period: true },
        });

        if (locked) {
          throw new BusinessException(
            ErrorCode.ERR_PERIOD_LOCKED,
            `Không thể thêm, sửa hoặc xóa lịch nghỉ lễ thuộc kỳ lương ${locked.period} đã chốt khóa cứng.`,
          );
        }
      },
    );
  }

  async hasLockedPayrollInPeriod(
    tenantId: string,
    branchId: string,
    period: string,
  ): Promise<boolean> {
    const locked = await this.prisma.payrollRecord.findFirst({
      where: {
        tenantId,
        branchId,
        period,
        status: PayrollStatus.locked,
      },
      select: { id: true },
    });
    return Boolean(locked);
  }

  // ───────────────────────── P1: Chính sách Tham số Tính lương ─────────────────────────

  async listPolicies(tenantId: string): Promise<PayrollPoliciesOverview> {
    const todayDb = new Date(`${nowUtc().toISOString().slice(0, 10)}T00:00:00.000Z`);
    const [effectivePolicies, rows] = await Promise.all([
      this.resolveEffectivePoliciesAt(tenantId, todayDb),
      this.prisma.payrollPolicy.findMany({
        where: { tenantId },
        orderBy: [{ type: 'asc' }, { effectiveFrom: 'desc' }],
      }),
    ]);

    return {
      effectivePolicies,
      history: rows.map((r) => this.toPolicyView(r)),
    };
  }

  async createPolicy(
    tenantId: string,
    dto: CreatePayrollPolicyDto,
  ): Promise<PayrollPolicyView> {
    this.validatePolicyValue(dto.type, dto.rate);
    const effectiveFrom = this.parseYmdOrThrow(
      dto.effectiveFrom,
      'effectiveFrom',
    );
    const effectivePeriod = dto.effectiveFrom.slice(0, 7);

    const anyLockedInTenantPeriod = await this.prisma.payrollRecord.findFirst({
      where: {
        tenantId,
        period: { gte: effectivePeriod },
        status: PayrollStatus.locked,
      },
      select: { period: true },
    });

    if (anyLockedInTenantPeriod) {
      throw new BusinessException(
        ErrorCode.ERR_PERIOD_LOCKED,
        `Kỳ lương ${anyLockedInTenantPeriod.period} đã chốt khóa cứng, không thể chèn chính sách lương có ngày hiệu lực lùi vào hoặc trước kỳ đã khóa.`,
      );
    }

    const lockKey = `payroll-policy:${tenantId}:${dto.type}`;
    const created = await this.prisma.withAdvisoryLock(lockKey, async (tx) => {
      const latest = await tx.payrollPolicy.findFirst({
        where: { tenantId, type: dto.type },
        orderBy: { effectiveFrom: 'desc' },
      });

      if (latest && effectiveFrom.getTime() <= latest.effectiveFrom.getTime()) {
        throw new BusinessException(
          ErrorCode.ERR_CONFLICT,
          `Ngày hiệu lực mới của chính sách "${dto.type}" phải lớn hơn ngày hiệu lực gần nhất (${this.formatYmd(latest.effectiveFrom)}).`,
        );
      }

      await tx.payrollPolicy.updateMany({
        where: {
          tenantId,
          type: dto.type,
          effectiveTo: null,
        },
        data: {
          effectiveTo: new Date(effectiveFrom.getTime() - ONE_DAY_MS),
        },
      });

      return tx.payrollPolicy.create({
        data: {
          tenantId,
          type: dto.type,
          rate: dto.rate,
          effectiveFrom,
          effectiveTo: null,
        },
      });
    });

    await this.auditService.record({
      tenantId,
      action: AuditAction.CREATE,
      targetTable: AUDIT_TABLES.PAYROLL_POLICIES,
      targetId: created.id,
      newValues: {
        type: created.type,
        rate: Number(created.rate),
        effectiveFrom: this.formatYmd(created.effectiveFrom),
      },
    });

    return this.toPolicyView(created);
  }

  // ───────────────────────── P2: Chạy Tính / Tính lại Bảng Lương Kỳ ─────────────────────────

  async generatePayroll(
    tenantId: string,
    actor: AuthenticatedUser,
    dto: GeneratePayrollDto,
  ): Promise<GeneratePayrollResultView> {
    this.employeeService.assertEmployeeInBranchScope(actor, dto.branchId, [
      BranchRole.owner,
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
        `Không thể chạy tính lương cho kỳ tương lai chưa bắt đầu (${dto.period}).`,
      );
    }

    if (await this.hasLockedPayrollInPeriod(tenantId, branch.id, dto.period)) {
      throw new BusinessException(
        ErrorCode.ERR_PERIOD_LOCKED,
        `Bảng lương kỳ ${dto.period} của chi nhánh này đã chốt khóa cứng, cấm tính lại hoặc sửa đổi.`,
      );
    }

    if (dto.async) {
      const job = await this.payrollQueue.add(
        JOB_NAMES.CALCULATE_MONTHLY_PAYROLL,
        {
          tenantId,
          branchId: branch.id,
          period: dto.period,
          actorUserId: actor.userId,
          resetManualItems: Boolean(dto.resetManualItems),
        },
      );

      return {
        branchId: branch.id,
        period: dto.period,
        queued: true,
        jobId: String(job.id ?? ''),
        generatedCount: 0,
        skippedCount: 0,
        totalGrossAmount: 0,
        totalNetAmount: 0,
        currency: branch.currency,
        warnings: [],
        records: [],
      };
    }

    return this.executeBranchPayrollCalculation({
      tenantId,
      branchId: branch.id,
      period: dto.period,
      actorUserId: actor.userId,
      resetManualItems: Boolean(dto.resetManualItems),
    });
  }

  async executeBranchPayrollCalculation(
    params: CalculateMonthlyPayrollJobData,
  ): Promise<GeneratePayrollResultView> {
    const branch = await this.tenantService.getActiveBranchOrThrow(
      params.tenantId,
      params.branchId,
    );

    const { periodStart, periodEnd, periodStartYmd, periodEndYmd } =
      this.resolvePeriodBounds(params.period);

    const allMonthDatesYmd = this.enumerateDatesYmd(
      periodStartYmd,
      periodEndYmd,
    );
    const totalCalendarDaysInMonth = allMonthDatesYmd.length;
    const scheduledWorkdaysInMonth = Math.max(
      1,
      allMonthDatesYmd.filter((ymd) => !this.isWeeklyOffDay(ymd, branch))
        .length,
    );

    const [policies, holidays, eligibleEmployees, pendingLeavesCount] =
      await Promise.all([
        this.resolveEffectivePoliciesAt(params.tenantId, periodEnd),
        this.tenantService.listHolidaysInRange(
          params.tenantId,
          branch.id,
          periodStart,
          periodEnd,
        ),
        this.employeeService.listPayrollEligibleEmployeesForBranchPeriod({
          tenantId: params.tenantId,
          branchId: branch.id,
          periodStart,
          periodEnd,
        }),
        this.leaveService.countBranchPendingLeavesInRange({
          tenantId: params.tenantId,
          branchId: branch.id,
          periodStart,
          periodEnd,
        }),
      ]);

    const warnings: string[] = [];
    if (pendingLeavesCount > 0) {
      warnings.push(
        `Chi nhánh đang còn ${pendingLeavesCount} đơn nghỉ phép chờ duyệt (pending) trong kỳ ${params.period}.`,
      );
    }

    const employeeIds = eligibleEmployees.map((e) => e.id);
    const [summaries, approvedLeaves] = await Promise.all([
      this.attendanceSummaryService.getBranchAttributedSummariesForPayroll({
        tenantId: params.tenantId,
        branchId: branch.id,
        periodStart,
        periodEnd,
        employeeIds,
      }),
      this.leaveService.listBranchApprovedLeavesInRange({
        tenantId: params.tenantId,
        branchId: branch.id,
        periodStart,
        periodEnd,
        employeeIds,
      }),
    ]);

    const summariesByEmployee = new Map<string, DailyAttendanceSummaryView[]>();
    for (const s of summaries) {
      const list = summariesByEmployee.get(s.employeeId) ?? [];
      list.push(s);
      summariesByEmployee.set(s.employeeId, list);
    }

    const leavesByEmployee = new Map<string, LeaveRequest[]>();
    for (const lv of approvedLeaves) {
      const list = leavesByEmployee.get(lv.employeeId) ?? [];
      list.push(lv);
      leavesByEmployee.set(lv.employeeId, list);
    }

    const lockKey = `payroll:${branch.id}:${params.period}`;
    const savedRecords = await this.prisma.withAdvisoryLock(
      lockKey,
      async (tx) => {
        const lockedCheck = await tx.payrollRecord.findFirst({
          where: {
            tenantId: params.tenantId,
            branchId: branch.id,
            period: params.period,
            status: PayrollStatus.locked,
          },
          select: { id: true },
        });

        if (lockedCheck) {
          throw new BusinessException(
            ErrorCode.ERR_PERIOD_LOCKED,
            `Bảng lương kỳ ${params.period} đã chốt khóa cứng.`,
          );
        }

        const results: Array<
          PayrollRecord & {
            employee: {
              id: string;
              employeeCode: string;
              fullName: string;
              departmentId: string | null;
            };
          }
        > = [];

        for (const emp of eligibleEmployees) {
          if (emp.compensationHistory.length === 0) {
            warnings.push(
              `Nhân sự ${emp.employeeCode} (${emp.fullName}) chưa thiết lập hợp đồng lương tại chi nhánh cho kỳ ${params.period}, đã bỏ qua.`,
            );
            continue;
          }

          const empSummaries = summariesByEmployee.get(emp.id) ?? [];
          for (const s of empSummaries) {
            if (s.firstCheckIn && !s.lastCheckOut) {
              warnings.push(
                `Nhân sự ${emp.employeeCode} còn dòng công ngày ${s.date} chưa có giờ Check-out.`,
              );
            }
          }

          const empLeaves = leavesByEmployee.get(emp.id) ?? [];
          const computedEmp = this.computeEmployeePeriodItems({
            employee: emp,
            branch,
            periodStartYmd,
            periodEndYmd,
            totalCalendarDaysInMonth,
            scheduledWorkdaysInMonth,
            holidays,
            policies,
            summaries: empSummaries,
            leaves: empLeaves,
          });

          const existingRecord = await tx.payrollRecord.findUnique({
            where: {
              employeeId_period_branchId: {
                employeeId: emp.id,
                period: params.period,
                branchId: branch.id,
              },
            },
            include: { lineItems: true },
          });

          const preservedManualItems: ProposedLineItem[] =
            !params.resetManualItems && existingRecord
              ? existingRecord.lineItems
                  .filter((li) => this.isManualLineItem(li))
                  .map((li) => ({
                    itemType: li.itemType,
                    amount: Number(li.amount),
                    note: li.note ?? MANUAL_NOTE_PREFIX.trim(),
                  }))
              : [];

          const allItems = [
            ...computedEmp.autoItems,
            ...preservedManualItems,
          ];

          const financials = this.computeRecordFinancialTotals({
            items: allItems,
            baseSalaryForInsurance: computedEmp.totalBaseSalary,
            isFullTimeContract: computedEmp.isFullTime,
            proratedPersonalDeduction: computedEmp.proratedPersonalDeduction,
            policies,
          });

          const upserted = existingRecord
            ? await tx.payrollRecord.update({
                where: { id: existingRecord.id },
                data: {
                  status: PayrollStatus.draft,
                  grossAmount: financials.grossAmount,
                  socialInsuranceAmount: financials.socialInsuranceAmount,
                  taxAmount: financials.taxAmount,
                  totalDeductions: financials.totalDeductions,
                  netAmount: financials.netAmount,
                  currency: branch.currency,
                  reviewedBy: null,
                  lockedBy: null,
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
              })
            : await tx.payrollRecord.create({
                data: {
                  tenantId: params.tenantId,
                  branchId: branch.id,
                  employeeId: emp.id,
                  period: params.period,
                  status: PayrollStatus.draft,
                  grossAmount: financials.grossAmount,
                  socialInsuranceAmount: financials.socialInsuranceAmount,
                  taxAmount: financials.taxAmount,
                  totalDeductions: financials.totalDeductions,
                  netAmount: financials.netAmount,
                  currency: branch.currency,
                  createdBy: params.actorUserId,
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

          if (params.resetManualItems) {
            await tx.payrollLineItem.deleteMany({
              where: { payrollRecordId: upserted.id },
            });
          } else {
            await tx.payrollLineItem.deleteMany({
              where: {
                payrollRecordId: upserted.id,
                OR: [
                  {
                    itemType: {
                      in: [
                        PayrollItemType.base_salary,
                        PayrollItemType.overtime_pay,
                      ],
                    },
                  },
                  { note: null },
                  { NOT: { note: { startsWith: MANUAL_NOTE_PREFIX } } },
                ],
              },
            });
          }

          if (computedEmp.autoItems.length > 0) {
            await tx.payrollLineItem.createMany({
              data: computedEmp.autoItems.map((item) => ({
                tenantId: params.tenantId,
                branchId: branch.id,
                payrollRecordId: upserted.id,
                itemType: item.itemType,
                amount: item.amount,
                note: item.note.slice(0, 500),
              })),
            });
          }

          results.push(upserted);
        }

        return results;
      },
    );

    const recordViews = savedRecords.map((r) => this.toRecordView(r));
    const totalGross = this.roundMoney(
      recordViews.reduce((sum, r) => sum + r.grossAmount, 0),
    );
    const totalNet = this.roundMoney(
      recordViews.reduce((sum, r) => sum + r.netAmount, 0),
    );

    if (params.resetManualItems && recordViews.length > 0) {
      await this.auditService.record({
        tenantId: params.tenantId,
        actorId: params.actorUserId,
        action: AuditAction.UPDATE,
        targetTable: AUDIT_TABLES.PAYROLL_RECORDS,
        targetId: branch.id,
        newValues: {
          period: params.period,
          resetManualItems: true,
          generatedCount: recordViews.length,
          totalGrossAmount: totalGross,
          totalNetAmount: totalNet,
        },
      });
    }

    return {
      branchId: branch.id,
      period: params.period,
      queued: false,
      generatedCount: recordViews.length,
      skippedCount: Math.max(0, eligibleEmployees.length - recordViews.length),
      totalGrossAmount: totalGross,
      totalNetAmount: totalNet,
      currency: branch.currency,
      warnings,
      records: recordViews,
    };
  }

  // ───────────────────────── P3: Tra cứu Bảng lương & Phiếu lương Cá nhân ─────────────────────────

  async listPayrollRecords(
    tenantId: string,
    actor: AuthenticatedUser,
    query: FilterPayrollRecordDto,
  ): Promise<PaginatedResult<PayrollRecordView>> {
    const canViewBranchPayroll = this.isOwnerOrAccountant(actor);
    const where: Prisma.PayrollRecordWhereInput = {
      tenantId,
      ...(query.period ? { period: query.period } : {}),
    };

    if (!canViewBranchPayroll) {
      // Bảo mật lương (EMPLOYEE_MODULE.md 2.1): staff & manager chỉ xem được phiếu lương của chính mình khi đã reviewed / locked
      if (!actor.employeeId) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Bạn không có quyền xem bảng lương.',
        );
      }
      if (query.employeeId && query.employeeId !== actor.employeeId) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Bạn chỉ được phép xem phiếu lương cá nhân của chính mình.',
        );
      }

      const allowedPersonalStatuses: PayrollStatus[] = [
        PayrollStatus.reviewed,
        PayrollStatus.locked,
      ];

      if (query.status && !allowedPersonalStatuses.includes(query.status)) {
        return {
          items: [],
          meta: PaginationMetaDto.create(0, query.page, query.limit),
        };
      }

      where.employeeId = actor.employeeId;
      where.status = query.status
        ? query.status
        : { in: allowedPersonalStatuses };
      if (query.branchId) {
        where.branchId = query.branchId;
      }
    } else {
      const scope = this.employeeService.resolveAccessibleBranchIds(actor, [
        BranchRole.owner,
        BranchRole.accountant,
      ]);

      if (scope !== 'ALL') {
        if (query.branchId && !scope.includes(query.branchId)) {
          throw new BusinessException(
            ErrorCode.ERR_FORBIDDEN_ROLE,
            'Bạn không có quyền xem bảng lương của chi nhánh này.',
          );
        }
        where.branchId = query.branchId ? query.branchId : { in: scope };
      } else if (query.branchId) {
        where.branchId = query.branchId;
      }

      if (query.employeeId) {
        where.employeeId = query.employeeId;
      }
      if (query.status) {
        where.status = query.status;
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
      this.prisma.payrollRecord.count({ where }),
      this.prisma.payrollRecord.findMany({
        where,
        orderBy: [{ period: 'desc' }, { createdAt: 'desc' }],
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
      items: rows.map((r) => this.toRecordView(r)),
      meta: PaginationMetaDto.create(total, query.page, query.limit),
    };
  }

  async getPayrollRecordDetail(
    tenantId: string,
    actor: AuthenticatedUser,
    recordId: string,
  ): Promise<PayrollRecordDetailView> {
    const row = await this.prisma.payrollRecord.findFirst({
      where: { id: recordId, tenantId },
      include: {
        employee: {
          select: {
            id: true,
            employeeCode: true,
            fullName: true,
            departmentId: true,
          },
        },
        lineItems: {
          orderBy: { itemType: 'asc' },
        },
      },
    });

    if (!row) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy phiếu lương.',
      );
    }

    const canManageBranchPayroll = this.canAccessBranchPayroll(
      actor,
      row.branchId,
    );

    if (!canManageBranchPayroll) {
      if (actor.employeeId !== row.employeeId) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Bạn không có quyền xem phiếu lương của nhân sự khác.',
        );
      }
      if (
        row.status !== PayrollStatus.reviewed &&
        row.status !== PayrollStatus.locked
      ) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Phiếu lương kỳ này đang trong quá trình kế toán lập nháp, chưa phát hành.',
        );
      }
    }

    return {
      ...this.toRecordView(row),
      lineItems: row.lineItems.map((li) => this.toLineItemView(li)),
    };
  }

  // ───────────────────────── P4: Thêm / Xóa Khoản mục Lương Thủ công ─────────────────────────

  async addManualLineItem(
    tenantId: string,
    actor: AuthenticatedUser,
    recordId: string,
    dto: AddPayrollLineItemDto,
  ): Promise<PayrollRecordDetailView> {
    const record = await this.prisma.payrollRecord.findFirst({
      where: { id: recordId, tenantId },
    });

    if (!record) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy phiếu lương.',
      );
    }

    this.employeeService.assertEmployeeInBranchScope(actor, record.branchId, [
      BranchRole.owner,
      BranchRole.accountant,
    ]);

    this.assertRecordIsEditableDraft(record);

    const { periodStart, periodEnd } = this.resolvePeriodBounds(record.period);
    const [policies, empList] = await Promise.all([
      this.resolveEffectivePoliciesAt(tenantId, periodEnd),
      this.employeeService.listPayrollEligibleEmployeesForBranchPeriod({
        tenantId,
        branchId: record.branchId,
        periodStart,
        periodEnd,
      }),
    ]);

    const targetEmp = empList.find((e) => e.id === record.employeeId);
    const lockKey = `payroll:${record.branchId}:${record.period}`;

    const addOutcome = await this.prisma.withAdvisoryLock(
      lockKey,
      async (tx) => {
        const current = await tx.payrollRecord.findFirst({
          where: { id: record.id, tenantId },
        });
        if (!current) {
          throw new BusinessException(
            ErrorCode.ERR_NOT_FOUND,
            'Không tìm thấy phiếu lương.',
          );
        }
        this.assertRecordIsEditableDraft(current);

        const taggedNote = dto.note.startsWith(MANUAL_NOTE_PREFIX)
          ? dto.note
          : `${MANUAL_NOTE_PREFIX}${dto.note}`;

        const createdItem = await tx.payrollLineItem.create({
          data: {
            tenantId,
            branchId: current.branchId,
            payrollRecordId: current.id,
            itemType: dto.itemType,
            amount: this.roundMoney(dto.amount),
            note: taggedNote.slice(0, 500),
          },
        });

        await this.recalculateSavedRecordTotalsInTx({
          tx,
          recordId: current.id,
          periodStart,
          periodEnd,
          compensations: targetEmp?.compensationHistory ?? [],
          policies,
        });

        return {
          beforeTotals: {
            grossAmount: Number(current.grossAmount),
            totalDeductions: Number(current.totalDeductions),
            netAmount: Number(current.netAmount),
          },
          createdItem,
        };
      },
    );

    const updatedDetail = await this.getPayrollRecordDetail(
      tenantId,
      actor,
      record.id,
    );

    await this.auditService.record({
      tenantId,
      actorId: actor.userId,
      action: AuditAction.UPDATE,
      targetTable: AUDIT_TABLES.PAYROLL_RECORDS,
      targetId: record.id,
      oldValues: {
        employeeId: record.employeeId,
        period: record.period,
        ...addOutcome.beforeTotals,
      },
      newValues: {
        employeeId: record.employeeId,
        period: record.period,
        addedItem: {
          id: addOutcome.createdItem.id,
          itemType: addOutcome.createdItem.itemType,
          amount: Number(addOutcome.createdItem.amount),
          note: dto.note,
        },
        grossAmount: updatedDetail.grossAmount,
        totalDeductions: updatedDetail.totalDeductions,
        netAmount: updatedDetail.netAmount,
      },
    });

    return updatedDetail;
  }

  async removeManualLineItem(
    tenantId: string,
    actor: AuthenticatedUser,
    recordId: string,
    itemId: string,
  ): Promise<PayrollRecordDetailView> {
    const record = await this.prisma.payrollRecord.findFirst({
      where: { id: recordId, tenantId },
    });

    if (!record) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy phiếu lương.',
      );
    }

    this.employeeService.assertEmployeeInBranchScope(actor, record.branchId, [
      BranchRole.owner,
      BranchRole.accountant,
    ]);

    this.assertRecordIsEditableDraft(record);

    const { periodStart, periodEnd } = this.resolvePeriodBounds(record.period);
    const [policies, empList] = await Promise.all([
      this.resolveEffectivePoliciesAt(tenantId, periodEnd),
      this.employeeService.listPayrollEligibleEmployeesForBranchPeriod({
        tenantId,
        branchId: record.branchId,
        periodStart,
        periodEnd,
      }),
    ]);

    const targetEmp = empList.find((e) => e.id === record.employeeId);
    const lockKey = `payroll:${record.branchId}:${record.period}`;

    const removeOutcome = await this.prisma.withAdvisoryLock(
      lockKey,
      async (tx) => {
        const current = await tx.payrollRecord.findFirst({
          where: { id: record.id, tenantId },
        });
        if (!current) {
          throw new BusinessException(
            ErrorCode.ERR_NOT_FOUND,
            'Không tìm thấy phiếu lương.',
          );
        }
        this.assertRecordIsEditableDraft(current);

        const lineItem = await tx.payrollLineItem.findFirst({
          where: {
            id: itemId,
            tenantId,
            payrollRecordId: current.id,
          },
        });

        if (!lineItem) {
          throw new BusinessException(
            ErrorCode.ERR_NOT_FOUND,
            'Không tìm thấy dòng khoản mục lương.',
          );
        }

        if (!this.isManualLineItem(lineItem)) {
          throw new BusinessException(
            ErrorCode.ERR_VALIDATION,
            'Chỉ được phép xóa các khoản mục do Kế toán thêm thủ công (không thể xóa dòng lương công tự động).',
          );
        }

        await tx.payrollLineItem.delete({
          where: { id: lineItem.id },
        });

        await this.recalculateSavedRecordTotalsInTx({
          tx,
          recordId: current.id,
          periodStart,
          periodEnd,
          compensations: targetEmp?.compensationHistory ?? [],
          policies,
        });

        return {
          beforeTotals: {
            grossAmount: Number(current.grossAmount),
            totalDeductions: Number(current.totalDeductions),
            netAmount: Number(current.netAmount),
          },
          removedItem: {
            id: lineItem.id,
            itemType: lineItem.itemType,
            amount: Number(lineItem.amount),
            note: lineItem.note
              ? lineItem.note.replace(MANUAL_NOTE_PREFIX, '')
              : null,
          },
        };
      },
    );

    const updatedDetail = await this.getPayrollRecordDetail(
      tenantId,
      actor,
      record.id,
    );

    await this.auditService.record({
      tenantId,
      actorId: actor.userId,
      action: AuditAction.UPDATE,
      targetTable: AUDIT_TABLES.PAYROLL_RECORDS,
      targetId: record.id,
      oldValues: {
        employeeId: record.employeeId,
        period: record.period,
        removedItem: removeOutcome.removedItem,
        ...removeOutcome.beforeTotals,
      },
      newValues: {
        employeeId: record.employeeId,
        period: record.period,
        grossAmount: updatedDetail.grossAmount,
        totalDeductions: updatedDetail.totalDeductions,
        netAmount: updatedDetail.netAmount,
      },
    });

    return updatedDetail;
  }

  // ───────────────────────── P5: Trình duyệt, Phê duyệt & Khóa cứng Liên hoàn ─────────────────────────

  async submitPeriodForReview(
    tenantId: string,
    actor: AuthenticatedUser,
    dto: PayrollPeriodActionDto,
  ): Promise<PayrollPeriodTransitionResult> {
    this.employeeService.assertEmployeeInBranchScope(actor, dto.branchId, [
      BranchRole.owner,
      BranchRole.accountant,
    ]);

    await this.tenantService.getActiveBranchOrThrow(tenantId, dto.branchId);
    const lockKey = `payroll:${dto.branchId}:${dto.period}`;

    const result = await this.prisma.withAdvisoryLock(lockKey, async (tx) => {
      const records = await tx.payrollRecord.findMany({
        where: { tenantId, branchId: dto.branchId, period: dto.period },
        select: { id: true, status: true },
      });

      if (records.length === 0) {
        throw new BusinessException(
          ErrorCode.ERR_NOT_FOUND,
          `Chưa có bảng lương nháp nào cho kỳ ${dto.period}. Vui lòng chạy tính lương trước.`,
        );
      }

      if (records.some((r) => r.status === PayrollStatus.locked)) {
        throw new BusinessException(
          ErrorCode.ERR_PERIOD_LOCKED,
          `Bảng lương kỳ ${dto.period} đã chốt khóa cứng.`,
        );
      }

      if (records.some((r) => r.status !== PayrollStatus.draft)) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          `Chỉ có thể trình duyệt khi toàn bộ phiếu lương trong kỳ đang ở trạng thái nháp (draft).`,
        );
      }

      const updated = await tx.payrollRecord.updateMany({
        where: {
          tenantId,
          branchId: dto.branchId,
          period: dto.period,
          status: PayrollStatus.draft,
        },
        data: {
          status: PayrollStatus.pending_review,
        },
      });

      return {
        branchId: dto.branchId,
        period: dto.period,
        status: PayrollStatus.pending_review,
        affectedRecords: updated.count,
      };
    });

    await Promise.all([
      this.auditService.record({
        tenantId,
        actorId: actor.userId,
        action: AuditAction.UPDATE,
        targetTable: AUDIT_TABLES.PAYROLL_RECORDS,
        targetId: dto.branchId,
        oldValues: { period: dto.period, status: PayrollStatus.draft },
        newValues: {
          period: dto.period,
          status: PayrollStatus.pending_review,
          affectedRecords: result.affectedRecords,
        },
      }),
      this.notificationService.notifyBranchRoles({
        tenantId,
        branchId: dto.branchId,
        roles: [BranchRole.owner],
        excludeUserId: actor.userId,
        type: NOTIFICATION_TYPES.PAYROLL_SUBMITTED,
        title: `Bảng lương kỳ ${dto.period} đang chờ phê duyệt`,
        body: `Kế toán vừa gửi trình duyệt ${result.affectedRecords} phiếu lương của kỳ ${dto.period}. Vui lòng kiểm tra và phê duyệt.`,
        relatedEntityId: dto.branchId,
      }),
    ]);

    return result;
  }

  async reviewPeriod(
    tenantId: string,
    actor: AuthenticatedUser,
    dto: ReviewPayrollPeriodDto,
  ): Promise<PayrollPeriodTransitionResult> {
    if (!this.isOwner(actor)) {
      throw new BusinessException(
        ErrorCode.ERR_FORBIDDEN_ROLE,
        'Chỉ Chủ sở hữu (owner) mới có quyền phê duyệt bảng lương.',
      );
    }

    await this.tenantService.getActiveBranchOrThrow(tenantId, dto.branchId);
    const lockKey = `payroll:${dto.branchId}:${dto.period}`;

    const reviewOutcome = await this.prisma.withAdvisoryLock(
      lockKey,
      async (tx) => {
        const records = await tx.payrollRecord.findMany({
          where: { tenantId, branchId: dto.branchId, period: dto.period },
          select: { id: true, employeeId: true, status: true },
        });

        if (records.length === 0) {
          throw new BusinessException(
            ErrorCode.ERR_NOT_FOUND,
            `Không tìm thấy bảng lương cho kỳ ${dto.period}.`,
          );
        }

        if (records.some((r) => r.status === PayrollStatus.locked)) {
          throw new BusinessException(
            ErrorCode.ERR_PERIOD_LOCKED,
            `Bảng lương kỳ ${dto.period} đã chốt khóa cứng.`,
          );
        }

        if (records.some((r) => r.status !== PayrollStatus.pending_review)) {
          throw new BusinessException(
            ErrorCode.ERR_VALIDATION,
            'Chỉ có thể phê duyệt hoặc trả lại bảng lương đang ở trạng thái chờ duyệt (pending_review).',
          );
        }

        const nextStatus =
          dto.action === 'approve'
            ? PayrollStatus.reviewed
            : PayrollStatus.draft;

        const updated = await tx.payrollRecord.updateMany({
          where: {
            tenantId,
            branchId: dto.branchId,
            period: dto.period,
            status: PayrollStatus.pending_review,
          },
          data: {
            status: nextStatus,
            reviewedBy: dto.action === 'approve' ? actor.userId : null,
          },
        });

        return {
          result: {
            branchId: dto.branchId,
            period: dto.period,
            status: nextStatus,
            affectedRecords: updated.count,
          },
          records,
        };
      },
    );

    if (dto.action === 'approve') {
      // Bảo mật thông báo nổi: Tuyệt đối không ghi số tiền lương vào body thông báo!
      await this.notificationService.notifyEmployeesWithIndividualEntities({
        tenantId,
        items: reviewOutcome.records.map((r) => ({
          employeeId: r.employeeId,
          relatedEntityId: r.id,
        })),
        excludeUserId: actor.userId,
        type: NOTIFICATION_TYPES.PAYROLL_PUBLISHED,
        title: `Phiếu lương kỳ ${dto.period} đã được phát hành`,
        body: `Phiếu lương kỳ ${dto.period} của bạn đã được phê duyệt và sẵn sàng để kiểm tra trên cổng nhân sự.`,
      });
    }

    await this.auditService.record({
      tenantId,
      actorId: actor.userId,
      action: AuditAction.UPDATE,
      targetTable: AUDIT_TABLES.PAYROLL_RECORDS,
      targetId: dto.branchId,
      oldValues: { period: dto.period, status: PayrollStatus.pending_review },
      newValues: {
        period: dto.period,
        status: reviewOutcome.result.status,
        affectedRecords: reviewOutcome.result.affectedRecords,
      },
    });

    return reviewOutcome.result;
  }

  async lockPeriod(
    tenantId: string,
    actor: AuthenticatedUser,
    dto: PayrollPeriodActionDto,
  ): Promise<PayrollPeriodTransitionResult> {
    if (!this.isOwner(actor)) {
      throw new BusinessException(
        ErrorCode.ERR_FORBIDDEN_ROLE,
        'Chỉ Chủ sở hữu (owner) mới có quyền chốt khóa cứng bảng lương.',
      );
    }

    await this.tenantService.getActiveBranchOrThrow(tenantId, dto.branchId);
    const { periodStart, periodEnd } = this.resolvePeriodBounds(dto.period);

    const pendingLeavesCount =
      await this.leaveService.countBranchPendingLeavesInRange({
        tenantId,
        branchId: dto.branchId,
        periodStart,
        periodEnd,
      });

    if (pendingLeavesCount > 0) {
      throw new BusinessException(
        ErrorCode.ERR_CONFLICT,
        `Không thể khóa cứng bảng lương khi vẫn còn ${pendingLeavesCount} đơn nghỉ phép chờ duyệt (pending) trong kỳ ${dto.period}.`,
      );
    }

    const lockKey = `payroll:${dto.branchId}:${dto.period}`;

    const lockedResult = await this.prisma.withAdvisoryLock(
      lockKey,
      async (tx) => {
      const records = await tx.payrollRecord.findMany({
        where: { tenantId, branchId: dto.branchId, period: dto.period },
        select: { id: true, status: true },
      });

      if (records.length === 0) {
        throw new BusinessException(
          ErrorCode.ERR_NOT_FOUND,
          `Không tìm thấy bảng lương cho kỳ ${dto.period}.`,
        );
      }

      if (records.every((r) => r.status === PayrollStatus.locked)) {
        throw new BusinessException(
          ErrorCode.ERR_CONFLICT,
          `Bảng lương kỳ ${dto.period} của chi nhánh này đã được khóa cứng trước đó.`,
        );
      }

      if (records.some((r) => r.status !== PayrollStatus.reviewed)) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          'Toàn bộ phiếu lương trong kỳ phải được phê duyệt (reviewed) trước khi chốt khóa cứng (locked).',
        );
      }

      // 1. Khóa cứng toàn bộ phiếu lương của kỳ
      const updated = await tx.payrollRecord.updateMany({
        where: {
          tenantId,
          branchId: dto.branchId,
          period: dto.period,
          status: PayrollStatus.reviewed,
        },
        data: {
          status: PayrollStatus.locked,
          lockedBy: actor.userId,
        },
      });

      // 2. Khóa cứng kỳ chấm công tương ứng ở Phân hệ 6
      await this.attendanceSummaryService.ensurePeriodLockedForPayroll(
        {
          tenantId,
          branchId: dto.branchId,
          period: dto.period,
          lockedBy: actor.userId,
        },
        tx,
      );

      // 3. Đóng băng toàn bộ đơn nghỉ phép approved sang locked ở Phân hệ 7
      const lockedLeavesCount = await this.leaveService.lockLeavesForPeriod(
        {
          tenantId,
          branchId: dto.branchId,
          period: dto.period,
        },
        tx,
      );

      return {
        branchId: dto.branchId,
        period: dto.period,
        status: PayrollStatus.locked,
        affectedRecords: updated.count,
        lockedLeavesCount,
      };
    });

    await this.auditService.record({
      tenantId,
      actorId: actor.userId,
      action: AuditAction.UPDATE,
      targetTable: AUDIT_TABLES.PAYROLL_RECORDS,
      targetId: dto.branchId,
      oldValues: { period: dto.period, status: PayrollStatus.reviewed },
      newValues: {
        period: dto.period,
        status: PayrollStatus.locked,
        affectedRecords: lockedResult.affectedRecords,
        lockedLeavesCount: lockedResult.lockedLeavesCount,
      },
    });

    return lockedResult;
  }

  // ───────────────────────── Private Core Calculation Engine ─────────────────────────

  private computeEmployeePeriodItems(params: {
    employee: PayrollEligibleEmployee;
    branch: Branch;
    periodStartYmd: string;
    periodEndYmd: string;
    totalCalendarDaysInMonth: number;
    scheduledWorkdaysInMonth: number;
    holidays: Holiday[];
    policies: EffectivePayrollPolicies;
    summaries: DailyAttendanceSummaryView[];
    leaves: LeaveRequest[];
  }): {
    autoItems: ProposedLineItem[];
    totalBaseSalary: number;
    isFullTime: boolean;
    proratedPersonalDeduction: number;
  } {
    const summariesByDate = new Map<string, DailyAttendanceSummaryView[]>();
    for (const s of params.summaries) {
      const list = summariesByDate.get(s.date) ?? [];
      list.push(s);
      summariesByDate.set(s.date, list);
    }

    const summaryLeaveDates = new Set<string>(
      params.summaries
        .filter((s) => s.status === AttendanceSummaryStatus.leave)
        .map((s) => s.date),
    );

    const { paidAnnualByDate, unpaidByDate } = this.buildLeaveCreditMaps(
      params.leaves,
      params.branch,
      params.holidays,
      summaryLeaveDates,
      params.periodStartYmd,
      params.periodEndYmd,
    );

    const empStartYmd = this.formatYmd(params.employee.employmentStartDate);
    const empEndYmd = params.employee.terminationDate
      ? this.formatYmd(params.employee.terminationDate)
      : '9999-12-31';

    const autoItems: ProposedLineItem[] = [];
    let totalBaseSalary = 0;
    let totalOtAndHolidayExtra = 0;
    const otNotes: string[] = [];
    let totalLateEarlyMinutes = 0;
    let contractCalendarDaysInBranch = 0;

    for (const comp of params.employee.compensationHistory) {
      const compStartYmd = this.formatYmd(comp.effectiveFrom);
      const compEndYmd = comp.effectiveTo
        ? this.formatYmd(comp.effectiveTo)
        : '9999-12-31';

      const segStartYmd = [
        params.periodStartYmd,
        compStartYmd,
        empStartYmd,
      ].sort()[2]!;
      const segEndYmd = [
        params.periodEndYmd,
        compEndYmd,
        empEndYmd,
      ].sort()[0]!;

      if (segStartYmd > segEndYmd) {
        continue;
      }

      const segDates = this.enumerateDatesYmd(segStartYmd, segEndYmd);
      contractCalendarDaysInBranch += segDates.length;

      const rate = Number(comp.rate);
      let segWorkHours = 0;
      let segOtHours = 0;
      let segCompletedShifts = 0;
      let segPayableDays = 0;
      let segHolidayExtraPay = 0;

      for (const ymd of segDates) {
        const daySummaries = summariesByDate.get(ymd) ?? [];
        const dayWorkHours = daySummaries.reduce(
          (acc, s) => acc + s.actualWorkHours,
          0,
        );
        const dayOtHours = daySummaries.reduce(
          (acc, s) => acc + s.overtimeHours,
          0,
        );
        const dayCompletedShifts = daySummaries.filter(
          (s) => s.actualWorkHours > 0,
        ).length;

        for (const s of daySummaries) {
          totalLateEarlyMinutes += s.lateMinutes + s.earlyLeaveMinutes;
        }

        segWorkHours += dayWorkHours;
        segOtHours += dayOtHours;
        segCompletedShifts += dayCompletedShifts;

        const holiday = this.findHolidayForYmd(ymd, params.holidays);
        const paidAnnual = paidAnnualByDate.get(ymd) ?? 0;
        const unpaidLv = unpaidByDate.get(ymd) ?? 0;
        const isOffDay = this.isWeeklyOffDay(ymd, params.branch);

        // Tính ngày hưởng lương cho daily & monthly
        let dayCredit = 0;
        if (dayWorkHours > 0) {
          if (unpaidLv === 0.5) {
            dayCredit = 0.5;
          } else {
            dayCredit = 1.0;
          }
        } else if (paidAnnual > 0) {
          dayCredit = paidAnnual;
        } else if (
          holiday &&
          holiday.isPaid &&
          !isOffDay &&
          (comp.payBasis === PayBasis.monthly || comp.contractType === 'full_time')
        ) {
          dayCredit = 1.0;
        }

        segPayableDays += dayCredit;

        // Thưởng hệ số đi làm ngày Lễ (phần vượt 1.0x)
        if (dayWorkHours > 0 && holiday && Number(holiday.multiplierRate) > 1) {
          const extraMult = Number(holiday.multiplierRate) - 1;
          if (comp.payBasis === PayBasis.hourly) {
            segHolidayExtraPay += dayWorkHours * rate * extraMult;
          } else if (comp.payBasis === PayBasis.shift) {
            segHolidayExtraPay += dayCompletedShifts * rate * extraMult;
          } else if (comp.payBasis === PayBasis.daily) {
            segHolidayExtraPay += rate * extraMult;
          } else {
            const dailyUnit = rate / params.scheduledWorkdaysInMonth;
            segHolidayExtraPay += dailyUnit * extraMult;
          }
        }
      }

      let segBaseAmount = 0;
      let segHourlyEq = 0;
      let segNote = '';

      if (comp.payBasis === PayBasis.hourly) {
        segBaseAmount = this.roundMoney(segWorkHours * rate);
        segHourlyEq = rate;
        segNote = `${AUTO_NOTE_PREFIX}Lương giờ (${segStartYmd}..${segEndYmd}): ${Number(segWorkHours.toFixed(2))}h x ${rate}`;
      } else if (comp.payBasis === PayBasis.shift) {
        segBaseAmount = this.roundMoney(segCompletedShifts * rate);
        segHourlyEq = rate / params.policies.standard_daily_hours;
        segNote = `${AUTO_NOTE_PREFIX}Lương ca (${segStartYmd}..${segEndYmd}): ${segCompletedShifts} ca x ${rate}`;
      } else if (comp.payBasis === PayBasis.daily) {
        segBaseAmount = this.roundMoney(segPayableDays * rate);
        segHourlyEq = rate / params.policies.standard_daily_hours;
        segNote = `${AUTO_NOTE_PREFIX}Lương ngày (${segStartYmd}..${segEndYmd}): ${segPayableDays} ngày công hưởng lương x ${rate}`;
      } else {
        segBaseAmount = this.roundMoney(
          (rate * segPayableDays) / params.scheduledWorkdaysInMonth,
        );
        segHourlyEq =
          rate /
          (params.policies.standard_monthly_days *
            params.policies.standard_daily_hours);
        segNote = `${AUTO_NOTE_PREFIX}Lương tháng (${segStartYmd}..${segEndYmd}): ${segPayableDays}/${params.scheduledWorkdaysInMonth} ngày công chuẩn x ${rate}`;
      }

      totalBaseSalary = this.roundMoney(totalBaseSalary + segBaseAmount);
      autoItems.push({
        itemType: PayrollItemType.base_salary,
        amount: segBaseAmount,
        note: segNote,
      });

      const segOtAmount = this.roundMoney(
        segOtHours * segHourlyEq * params.policies.overtime_multiplier +
          segHolidayExtraPay,
      );
      if (segOtAmount > 0) {
        totalOtAndHolidayExtra = this.roundMoney(
          totalOtAndHolidayExtra + segOtAmount,
        );
        otNotes.push(
          `${segStartYmd}..${segEndYmd}: OT ${Number(segOtHours.toFixed(2))}h (x${params.policies.overtime_multiplier})${segHolidayExtraPay > 0 ? ` + phụ trội Lễ ${this.roundMoney(segHolidayExtraPay)}` : ''}`,
        );
      }
    }

    if (totalOtAndHolidayExtra > 0) {
      autoItems.push({
        itemType: PayrollItemType.overtime_pay,
        amount: totalOtAndHolidayExtra,
        note: `${AUTO_NOTE_PREFIX}Tiền làm thêm giờ & phụ trội ngày Lễ (${otNotes.join('; ')})`,
      });
    }

    if (
      params.policies.late_penalty_per_minute > 0 &&
      totalLateEarlyMinutes > 0
    ) {
      const penaltyAmount = this.roundMoney(
        totalLateEarlyMinutes * params.policies.late_penalty_per_minute,
      );
      if (penaltyAmount > 0) {
        autoItems.push({
          itemType: PayrollItemType.late_penalty,
          amount: penaltyAmount,
          note: `${AUTO_NOTE_PREFIX}Khấu trừ đi trễ / về sớm (${totalLateEarlyMinutes} phút x ${params.policies.late_penalty_per_minute})`,
        });
      }
    }

    const latestComp =
      params.employee.compensationHistory[
        params.employee.compensationHistory.length - 1
      ];
    const isFullTime = latestComp?.contractType === 'full_time';

    const deductionRatio = Math.min(
      1,
      contractCalendarDaysInBranch / Math.max(1, params.totalCalendarDaysInMonth),
    );
    const proratedPersonalDeduction = this.roundMoney(
      params.policies.personal_deduction_amount * deductionRatio,
    );

    return {
      autoItems,
      totalBaseSalary,
      isFullTime,
      proratedPersonalDeduction,
    };
  }

  private computeRecordFinancialTotals(params: {
    items: Array<{ itemType: PayrollItemType; amount: number }>;
    baseSalaryForInsurance: number;
    isFullTimeContract: boolean;
    proratedPersonalDeduction: number;
    policies: EffectivePayrollPolicies;
  }): {
    grossAmount: number;
    socialInsuranceAmount: number;
    taxAmount: number;
    totalDeductions: number;
    netAmount: number;
  } {
    let grossAmount = 0;
    let latePenaltyTotal = 0;

    for (const item of params.items) {
      if (item.itemType === PayrollItemType.late_penalty) {
        latePenaltyTotal += item.amount;
      } else {
        grossAmount += item.amount;
      }
    }

    grossAmount = this.roundMoney(grossAmount);
    latePenaltyTotal = this.roundMoney(latePenaltyTotal);

    const socialInsuranceAmount =
      params.isFullTimeContract && params.policies.social_insurance_rate > 0
        ? this.roundMoney(
            params.baseSalaryForInsurance *
              params.policies.social_insurance_rate,
          )
        : 0;

    let taxAmount = 0;
    if (params.policies.flat_tax_rate > 0) {
      if (params.isFullTimeContract) {
        const taxableIncome = Math.max(
          0,
          grossAmount - socialInsuranceAmount - params.proratedPersonalDeduction,
        );
        taxAmount = this.roundMoney(
          taxableIncome * params.policies.flat_tax_rate,
        );
      } else if (grossAmount >= PART_TIME_TAX_THRESHOLD) {
        taxAmount = this.roundMoney(
          grossAmount * params.policies.flat_tax_rate,
        );
      }
    }

    const totalDeductions = this.roundMoney(
      socialInsuranceAmount + taxAmount + latePenaltyTotal,
    );
    const netAmount = this.roundMoney(Math.max(0, grossAmount - totalDeductions));

    return {
      grossAmount,
      socialInsuranceAmount,
      taxAmount,
      totalDeductions,
      netAmount,
    };
  }

  private async recalculateSavedRecordTotalsInTx(params: {
    tx: Prisma.TransactionClient;
    recordId: string;
    periodStart: Date;
    periodEnd: Date;
    compensations: EmployeeCompensationHistory[];
    policies: EffectivePayrollPolicies;
  }): Promise<void> {
    const items = await params.tx.payrollLineItem.findMany({
      where: { payrollRecordId: params.recordId },
    });

    const baseSalaryTotal = items
      .filter((i) => i.itemType === PayrollItemType.base_salary)
      .reduce((acc, i) => acc + Number(i.amount), 0);

    const latestComp =
      params.compensations[params.compensations.length - 1];
    const isFullTimeContract = latestComp?.contractType === 'full_time';

    const periodStartYmd = this.formatYmd(params.periodStart);
    const periodEndYmd = this.formatYmd(params.periodEnd);
    const totalMonthDays = this.enumerateDatesYmd(
      periodStartYmd,
      periodEndYmd,
    ).length;

    let contractDays = 0;
    for (const c of params.compensations) {
      const cs = [periodStartYmd, this.formatYmd(c.effectiveFrom)].sort()[1]!;
      const ce = [
        periodEndYmd,
        c.effectiveTo ? this.formatYmd(c.effectiveTo) : '9999-12-31',
      ].sort()[0]!;
      if (cs <= ce) {
        contractDays += this.enumerateDatesYmd(cs, ce).length;
      }
    }
    const ratio =
      contractDays > 0
        ? Math.min(1, contractDays / Math.max(1, totalMonthDays))
        : 1;

    const totals = this.computeRecordFinancialTotals({
      items: items.map((i) => ({
        itemType: i.itemType,
        amount: Number(i.amount),
      })),
      baseSalaryForInsurance: this.roundMoney(baseSalaryTotal),
      isFullTimeContract,
      proratedPersonalDeduction: this.roundMoney(
        params.policies.personal_deduction_amount * ratio,
      ),
      policies: params.policies,
    });

    await params.tx.payrollRecord.update({
      where: { id: params.recordId },
      data: {
        grossAmount: totals.grossAmount,
        socialInsuranceAmount: totals.socialInsuranceAmount,
        taxAmount: totals.taxAmount,
        totalDeductions: totals.totalDeductions,
        netAmount: totals.netAmount,
      },
    });
  }

  private buildLeaveCreditMaps(
    leaves: LeaveRequest[],
    branch: Branch,
    holidays: Holiday[],
    summaryLeaveDates: Set<string>,
    periodStartYmd: string,
    periodEndYmd: string,
  ): {
    paidAnnualByDate: Map<string, number>;
    unpaidByDate: Map<string, number>;
  } {
    const paidAnnualByDate = new Map<string, number>();
    const unpaidByDate = new Map<string, number>();

    for (const lv of leaves) {
      const startYmd = this.formatYmd(lv.startDate);
      const endYmd = this.formatYmd(lv.endDate);
      const isHalfDay = Number(lv.durationDays) === 0.5 && startYmd === endYmd;

      const clippedStart =
        startYmd < periodStartYmd ? periodStartYmd : startYmd;
      const clippedEnd = endYmd > periodEndYmd ? periodEndYmd : endYmd;
      if (clippedStart > clippedEnd) {
        continue;
      }

      const dates = this.enumerateDatesYmd(clippedStart, clippedEnd);
      for (const ymd of dates) {
        if (this.findHolidayForYmd(ymd, holidays)) {
          continue;
        }
        // Nếu ngày nghỉ cuối tuần có ca F&B đã được ghi nhận vào dòng công status = 'leave', vẫn tính phép
        if (
          this.isWeeklyOffDay(ymd, branch) &&
          !summaryLeaveDates.has(ymd) &&
          !(startYmd === endYmd && Number(lv.durationDays) > 0)
        ) {
          continue;
        }

        const credit = isHalfDay ? 0.5 : 1.0;
        if (lv.category === LeaveCategory.annual) {
          paidAnnualByDate.set(ymd, credit);
        } else {
          unpaidByDate.set(ymd, credit);
        }
      }
    }

    return { paidAnnualByDate, unpaidByDate };
  }

  private async resolveEffectivePoliciesAt(
    tenantId: string,
    targetDate: Date,
  ): Promise<EffectivePayrollPolicies> {
    const rows = await this.prisma.payrollPolicy.findMany({
      where: {
        tenantId,
        type: { in: [...PAYROLL_POLICY_TYPES] },
        effectiveFrom: { lte: targetDate },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: targetDate } }],
      },
      orderBy: { effectiveFrom: 'desc' },
    });

    const resolved: EffectivePayrollPolicies = { ...DEFAULT_PAYROLL_POLICIES };
    const seen = new Set<string>();

    for (const row of rows) {
      if (!seen.has(row.type) && row.type in resolved) {
        seen.add(row.type);
        resolved[row.type as PayrollPolicyType] = Number(row.rate);
      }
    }

    return resolved;
  }

  private validatePolicyValue(type: PayrollPolicyType, rate: number): void {
    if (type === 'standard_daily_hours' && (rate <= 0 || rate > 24)) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'standard_daily_hours phải lớn hơn 0 và không vượt quá 24 giờ.',
      );
    }
    if (type === 'standard_monthly_days' && (rate <= 0 || rate > 31)) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'standard_monthly_days phải lớn hơn 0 và không vượt quá 31 ngày.',
      );
    }
    if (
      (type === 'social_insurance_rate' || type === 'flat_tax_rate') &&
      (rate < 0 || rate > 1)
    ) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        `${type} là tỷ lệ thập phân trong đoạn [0..1] (ví dụ 0.105 cho 10.5%).`,
      );
    }
    if (type === 'overtime_multiplier' && (rate < 1 || rate > 10)) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'overtime_multiplier phải nằm trong đoạn [1..10].',
      );
    }
  }

  private assertRecordIsEditableDraft(record: PayrollRecord): void {
    if (record.status === PayrollStatus.locked) {
      throw new BusinessException(
        ErrorCode.ERR_PERIOD_LOCKED,
        'Phiếu lương này đã chốt khóa cứng, cấm chỉnh sửa khoản mục.',
      );
    }
    if (record.status !== PayrollStatus.draft) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        `Chỉ được thêm hoặc xóa khoản mục khi phiếu lương đang ở trạng thái nháp (hiện tại: "${record.status}").`,
      );
    }
  }

  private isManualLineItem(item: {
    itemType: PayrollItemType;
    note: string | null;
  }): boolean {
    if (
      item.itemType === PayrollItemType.base_salary ||
      item.itemType === PayrollItemType.overtime_pay
    ) {
      return false;
    }
    return Boolean(item.note?.startsWith(MANUAL_NOTE_PREFIX));
  }

  private findHolidayForYmd(ymd: string, holidays: Holiday[]): Holiday | null {
    const targetMs = new Date(`${ymd}T00:00:00.000Z`).getTime();
    return (
      holidays.find(
        (h) =>
          h.startDate.getTime() <= targetMs && h.endDate.getTime() >= targetMs,
      ) ?? null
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

  private roundMoney(val: number): number {
    return Number(val.toFixed(2));
  }

  private isOwner(actor: AuthenticatedUser): boolean {
    return actor.branchRoles.some((r) => r.role === BranchRole.owner);
  }

  private isOwnerOrAccountant(actor: AuthenticatedUser): boolean {
    return actor.branchRoles.some(
      (r) => r.role === BranchRole.owner || r.role === BranchRole.accountant,
    );
  }

  private canAccessBranchPayroll(
    actor: AuthenticatedUser,
    branchId: string,
  ): boolean {
    const scope = this.employeeService.resolveAccessibleBranchIds(actor, [
      BranchRole.owner,
      BranchRole.accountant,
    ]);
    return scope === 'ALL' || scope.includes(branchId);
  }

  private toPolicyView(row: PayrollPolicy): PayrollPolicyView {
    return {
      id: row.id,
      tenantId: row.tenantId,
      type: row.type,
      rate: Number(row.rate),
      effectiveFrom: this.formatYmd(row.effectiveFrom),
      effectiveTo: row.effectiveTo ? this.formatYmd(row.effectiveTo) : null,
      createdAt: row.createdAt,
    };
  }

  private toLineItemView(row: PayrollLineItem): PayrollLineItemView {
    const isManual = this.isManualLineItem(row);
    const cleanNote = row.note
      ? row.note
          .replace(MANUAL_NOTE_PREFIX, '')
          .replace(AUTO_NOTE_PREFIX, '')
      : null;

    return {
      id: row.id,
      itemType: row.itemType,
      amount: Number(row.amount),
      isManual,
      note: cleanNote,
    };
  }

  private toRecordView(
    row: PayrollRecord & {
      employee?: {
        id: string;
        employeeCode: string;
        fullName: string;
        departmentId: string | null;
      };
    },
  ): PayrollRecordView {
    return {
      id: row.id,
      tenantId: row.tenantId,
      branchId: row.branchId,
      employeeId: row.employeeId,
      period: row.period,
      status: row.status,
      grossAmount: Number(row.grossAmount),
      socialInsuranceAmount: Number(row.socialInsuranceAmount),
      taxAmount: Number(row.taxAmount),
      totalDeductions: Number(row.totalDeductions),
      netAmount: Number(row.netAmount),
      currency: row.currency,
      createdBy: row.createdBy,
      reviewedBy: row.reviewedBy,
      lockedBy: row.lockedBy,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      ...(row.employee ? { employee: row.employee } : {}),
    };
  }
}

/**
 * BullMQ Worker chạy ngầm xử lý tính bảng lương cho các chi nhánh quy mô lớn (QUEUE_NAMES.PAYROLL).
 */
@Processor(QUEUE_NAMES.PAYROLL, {
  drainDelay: 5,
  stalledInterval: 60_000,
})
export class PayrollProcessor extends WorkerHost {
  private readonly logger = new Logger(PayrollProcessor.name);

  constructor(private readonly payrollService: PayrollService) {
    super();
  }

  async process(
    job: Job<CalculateMonthlyPayrollJobData>,
  ): Promise<GeneratePayrollResultView | null> {
    if (job.name !== JOB_NAMES.CALCULATE_MONTHLY_PAYROLL) {
      this.logger.warn(`Bỏ qua job không xác định trên queue payroll: ${job.name}`);
      return null;
    }

    return this.payrollService.executeBranchPayrollCalculation(job.data);
  }
}
