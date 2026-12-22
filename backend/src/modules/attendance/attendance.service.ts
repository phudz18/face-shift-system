import { randomInt, randomUUID } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  AttendanceEventType,
  AttendanceMethod,
  BranchRole,
  Prisma,
  type AttendanceEvent,
  type Branch,
  type Shift,
  type ShiftTemplate,
} from '@prisma/client';
import type { Queue } from 'bullmq';
import dayjs from 'dayjs';
import timezone from 'dayjs/plugin/timezone.js';
import utc from 'dayjs/plugin/utc.js';
import {
  BusinessException,
  ErrorCode,
} from '../../common/constants/error-codes.constant.js';
import {
  ATTENDANCE_COOLDOWN_SECONDS,
  DEFAULT_TIMEZONE,
  EARLY_CHECKIN_MAX_MINUTES,
  FALLBACK_CODE_TTL_MINUTES,
  GEOFENCE_MAX_RADIUS_METERS,
  MAX_OFFLINE_FUTURE_SKEW_MINUTES,
  MAX_OFFLINE_SYNC_AGE_DAYS,
  MAX_PIN_ATTEMPTS,
  PIN_ATTEMPT_WINDOW_SECONDS,
  PIN_LOCKOUT_SECONDS,
} from '../../common/constants/system.constant.js';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator.js';
import type { PaginatedResult } from '../../common/dto/api-response.dto.js';
import { PaginationMetaDto } from '../../common/dto/pagination-meta.dto.js';
import { nowUtc, toBranchTime } from '../../common/utils/date-time.util.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import {
  JOB_NAMES,
  QUEUE_NAMES,
} from '../../core/queue/queue.constant.js';
import { RedisService } from '../../core/redis/redis.service.js';
import {
  STORAGE_PROVIDER,
  type IStorageProvider,
} from '../../core/storage/r2-storage.service.js';
import { BiometricService } from '../biometric/biometric.service.js';
import type { GeoLocationDto } from '../biometric/dto/verify-face.dto.js';
import { EmployeeService } from '../employee/employee.service.js';
import { ShiftService } from '../shift/shift.service.js';
import { TenantService } from '../tenant/tenant.service.js';
import {
  AttendanceSummaryService,
  type RecalculateDailySummaryJobData,
} from './attendance-summary.service.js';
import type {
  FallbackCheckinDto,
  FilterAttendanceEventDto,
  IssueFallbackCodeDto,
  KioskAttendanceEventType,
  RequestEvidenceUploadUrlDto,
  VerifyFaceAttendanceDto,
} from './dto/checkin-event.dto.js';
import type {
  OfflineAttendanceEventItemDto,
  SyncOfflineBatchDto,
} from './dto/sync-offline-batch.dto.js';

dayjs.extend(utc);
dayjs.extend(timezone);

const EARTH_RADIUS_METERS = 6_371_000;
const MAX_EVENT_QUERY_DAYS = 62;

export interface VerifiedAttendanceIdentity {
  tenantId: string;
  branchId: string;
  kioskId: string;
  employeeId: string;
  employeeHomeBranchId: string;
  employeeCode: string;
  fullName: string;
  method: AttendanceMethod;
  verificationLogId: string | null;
  confidenceScore: number | null;
  occurredAt: Date;
}

/**
 * Strategy Pattern cho các phương thức xác thực chấm công (TECH_RULES.md Mục 1.1 - OCP).
 */
export interface IVerificationStrategy<TPayload = unknown> {
  readonly method: AttendanceMethod;
  verify(
    payload: TPayload,
    rawKioskKey: string | undefined,
  ): Promise<VerifiedAttendanceIdentity>;
}

class FaceVerificationStrategy
  implements IVerificationStrategy<VerifyFaceAttendanceDto>
{
  readonly method = AttendanceMethod.face_id;

  constructor(private readonly biometricService: BiometricService) {}

  async verify(
    payload: VerifyFaceAttendanceDto,
    rawKioskKey: string | undefined,
  ): Promise<VerifiedAttendanceIdentity> {
    const matched = await this.biometricService.verifyFaceFromKiosk(
      payload,
      rawKioskKey,
    );

    return {
      tenantId: matched.tenantId,
      branchId: matched.branchId,
      kioskId: matched.kioskId,
      employeeId: matched.employeeId,
      employeeHomeBranchId: matched.employeeHomeBranchId,
      employeeCode: matched.employeeCode,
      fullName: matched.fullName,
      method: this.method,
      verificationLogId: matched.verificationLogId,
      confidenceScore: matched.confidenceScore,
      occurredAt: matched.occurredAt,
    };
  }
}

abstract class BaseFallbackVerificationStrategy
  implements IVerificationStrategy<FallbackCheckinDto>
{
  abstract readonly method: AttendanceMethod;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
    private readonly biometricService: BiometricService,
    private readonly employeeService: EmployeeService,
  ) {}

  async verify(
    payload: FallbackCheckinDto,
    rawKioskKey: string | undefined,
  ): Promise<VerifiedAttendanceIdentity> {
    const kiosk = await this.biometricService.authenticateKiosk(
      payload.kioskId,
      rawKioskKey,
    );

    const lockKey = `attendance:pin-lock:${kiosk.id}`;
    const failKey = `attendance:pin-fail:${kiosk.id}`;

    if (await this.redisService.exists(lockKey)) {
      throw new BusinessException(
        ErrorCode.ERR_TOO_MANY_REQUESTS,
        'Thiết bị Kiosk đã nhập sai mã dự phòng quá 5 lần trong 1 phút. Chức năng nhập mã đang tạm khóa trong 5 phút.',
      );
    }

    if (!payload.employeeId && !payload.employeeCode) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Vui lòng cung cấp mã nhân viên (employeeCode) hoặc định danh nhân sự (employeeId).',
      );
    }

    const occurredAt = nowUtc();
    const employee = await this.employeeService.findActiveEmployeeForFallback(
      kiosk.tenantId,
      {
        employeeId: payload.employeeId,
        employeeCode: payload.employeeCode,
      },
    );

    const fallbackRow = employee
      ? await this.prisma.attendanceFallbackCode.findFirst({
          where: {
            tenantId: kiosk.tenantId,
            employeeId: employee.id,
            code: payload.code,
            usedAt: null,
            expiresAt: { gt: occurredAt },
          },
          orderBy: { expiresAt: 'desc' },
        })
      : null;

    if (!employee || !fallbackRow) {
      const failCount = await this.redisService.incrementWithWindow(
        failKey,
        PIN_ATTEMPT_WINDOW_SECONDS,
      );

      if (failCount >= MAX_PIN_ATTEMPTS) {
        await this.redisService.set(lockKey, '1', PIN_LOCKOUT_SECONDS);
      }

      if (failCount > MAX_PIN_ATTEMPTS) {
        throw new BusinessException(
          ErrorCode.ERR_TOO_MANY_REQUESTS,
          'Thiết bị Kiosk đã nhập sai mã dự phòng quá 5 lần trong 1 phút. Chức năng nhập mã bị khóa trong 5 phút.',
        );
      }

      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Mã chấm công dự phòng không chính xác hoặc đã hết hạn.',
      );
    }

    // Tiêu thụ mã dự phòng 1 lần một cách nguyên tử
    const consumed = await this.prisma.attendanceFallbackCode.updateMany({
      where: {
        id: fallbackRow.id,
        usedAt: null,
      },
      data: {
        usedAt: occurredAt,
      },
    });

    if (consumed.count === 0) {
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Mã chấm công dự phòng này vừa được sử dụng.',
      );
    }

    await this.redisService.del(failKey);
    await this.biometricService.touchKioskLastSeen(kiosk.id, occurredAt);

    return {
      tenantId: kiosk.tenantId,
      branchId: kiosk.branchId,
      kioskId: kiosk.id,
      employeeId: employee.id,
      employeeHomeBranchId: employee.branchId,
      employeeCode: employee.employeeCode,
      fullName: employee.fullName,
      method: this.method,
      verificationLogId: null,
      confidenceScore: null,
      occurredAt,
    };
  }
}

class PinFallbackVerificationStrategy extends BaseFallbackVerificationStrategy {
  readonly method = AttendanceMethod.pin_fallback;
}

class QrFallbackVerificationStrategy extends BaseFallbackVerificationStrategy {
  readonly method = AttendanceMethod.qr_fallback;
}

export interface IssuedFallbackCodeView {
  id: string;
  employeeId: string;
  employeeCode: string;
  fullName: string;
  branchId: string;
  code: string;
  expiresAt: Date;
  qrPayload: string;
}

export interface AttendanceCheckinResultView {
  eventId: string;
  tenantId: string;
  branchId: string;
  employeeId: string;
  employeeCode: string;
  fullName: string;
  shiftId: string | null;
  shiftName: string | null;
  businessDate: string;
  eventType: AttendanceEventType;
  method: AttendanceMethod;
  confidenceScore: number | null;
  occurredAt: Date;
  localTime: string;
}

export interface OfflineSyncItemResult {
  idempotencyKey: string;
  deviceSequence: number;
  status: 'accepted' | 'duplicate_ignored' | 'rejected';
  eventId?: string;
  eventType?: AttendanceEventType;
  businessDate?: string;
  errorCode?: string;
  message?: string;
}

export interface SyncOfflineBatchResultView {
  kioskId: string;
  total: number;
  acceptedCount: number;
  duplicateCount: number;
  rejectedCount: number;
  results: OfflineSyncItemResult[];
}

export interface AttendanceEventView extends AttendanceEvent {
  employee?: {
    id: string;
    employeeCode: string;
    fullName: string;
  };
}

export interface EvidenceUploadUrlView {
  uploadUrl: string;
  fileUrl: string;
  key: string;
  contentType: string;
  expiresInSeconds: number;
}

@Injectable()
export class AttendanceService {
  private readonly logger = new Logger(AttendanceService.name);
  private readonly strategies: ReadonlyMap<
    AttendanceMethod,
    IVerificationStrategy<unknown>
  >;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
    private readonly tenantService: TenantService,
    private readonly employeeService: EmployeeService,
    private readonly biometricService: BiometricService,
    private readonly shiftService: ShiftService,
    private readonly attendanceSummaryService: AttendanceSummaryService,
    @Inject(STORAGE_PROVIDER)
    private readonly storageProvider: IStorageProvider,
    @InjectQueue(QUEUE_NAMES.ATTENDANCE_SUMMARY)
    private readonly summaryQueue: Queue<RecalculateDailySummaryJobData>,
  ) {
    const faceStrategy = new FaceVerificationStrategy(this.biometricService);
    const pinStrategy = new PinFallbackVerificationStrategy(
      this.prisma,
      this.redisService,
      this.biometricService,
      this.employeeService,
    );
    const qrStrategy = new QrFallbackVerificationStrategy(
      this.prisma,
      this.redisService,
      this.biometricService,
      this.employeeService,
    );

    this.strategies = new Map<
      AttendanceMethod,
      IVerificationStrategy<unknown>
    >([
      [faceStrategy.method, faceStrategy as IVerificationStrategy<unknown>],
      [pinStrategy.method, pinStrategy as IVerificationStrategy<unknown>],
      [qrStrategy.method, qrStrategy as IVerificationStrategy<unknown>],
    ]);
  }

  // ───────────────────────── A1: Chấm công Khuôn mặt Trực tuyến ─────────────────────────

  async createEvidenceUploadUrl(
    dto: RequestEvidenceUploadUrlDto,
    rawKioskKey: string | undefined,
  ): Promise<EvidenceUploadUrlView> {
    const kiosk = await this.biometricService.authenticateKiosk(
      dto.kioskId,
      rawKioskKey,
    );

    const contentType = dto.contentType ?? 'image/jpeg';
    const ext =
      contentType === 'image/png'
        ? 'png'
        : contentType === 'image/webp'
          ? 'webp'
          : 'jpg';
    const yyyyMm = nowUtc().toISOString().slice(0, 7);
    const key = `tenants/${kiosk.tenantId}/attendance-evidence/${yyyyMm}/${randomUUID()}.${ext}`;
    const expiresInSeconds = 300;

    const uploadUrl = await this.storageProvider.getPresignedUploadUrl(
      key,
      contentType,
      expiresInSeconds,
    );

    return {
      uploadUrl,
      fileUrl: this.storageProvider.resolvePublicUrl(key),
      key,
      contentType,
      expiresInSeconds,
    };
  }

  async verifyFaceAndRecord(
    dto: VerifyFaceAttendanceDto,
    rawKioskKey: string | undefined,
  ): Promise<AttendanceCheckinResultView> {
    return this.executeOnlineCheckin({
      method: AttendanceMethod.face_id,
      idempotencyKey: dto.idempotencyKey,
      strategyPayload: dto,
      rawKioskKey,
      location: dto.location,
      evidenceImageUrl: dto.evidenceImageUrl,
      requestedEventType: dto.eventType,
    });
  }

  // ───────────────────────── A2: Cấp mã & Chấm công bằng Mã PIN / QR Dự phòng ─────────────────────────

  async issueFallbackCode(
    tenantId: string,
    actor: AuthenticatedUser,
    dto: IssueFallbackCodeDto,
  ): Promise<IssuedFallbackCodeView> {
    const targetEmployeeId = dto.employeeId ?? actor.employeeId;
    if (!targetEmployeeId) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Tài khoản chưa gắn với hồ sơ nhân sự, vui lòng chỉ định employeeId cần cấp mã.',
      );
    }

    const employee = await this.employeeService.getActiveEmployeeOrThrow(
      tenantId,
      targetEmployeeId,
    );

    if (actor.employeeId !== employee.id) {
      this.employeeService.assertEmployeeInBranchScope(
        actor,
        employee.branchId,
        [BranchRole.owner, BranchRole.manager],
      );
    }

    const now = nowUtc();
    const expiresAt = new Date(
      now.getTime() + FALLBACK_CODE_TTL_MINUTES * 60_000,
    );
    const code = String(randomInt(100_000, 1_000_000));

    const created = await this.prisma.$transaction(async (tx) => {
      await tx.attendanceFallbackCode.updateMany({
        where: {
          tenantId,
          employeeId: employee.id,
          usedAt: null,
          expiresAt: { gt: now },
        },
        data: {
          expiresAt: now,
        },
      });

      return tx.attendanceFallbackCode.create({
        data: {
          tenantId,
          branchId: employee.branchId,
          employeeId: employee.id,
          code,
          expiresAt,
        },
      });
    });

    const qrPayload = JSON.stringify({
      employeeId: employee.id,
      employeeCode: employee.employeeCode,
      code,
      method: AttendanceMethod.qr_fallback,
      expiresAt: expiresAt.toISOString(),
    });

    return {
      id: created.id,
      employeeId: employee.id,
      employeeCode: employee.employeeCode,
      fullName: employee.fullName,
      branchId: employee.branchId,
      code,
      expiresAt,
      qrPayload,
    };
  }

  async checkinWithFallbackCode(
    dto: FallbackCheckinDto,
    rawKioskKey: string | undefined,
  ): Promise<AttendanceCheckinResultView> {
    const resolvedMethod = dto.method ?? AttendanceMethod.pin_fallback;
    return this.executeOnlineCheckin({
      method: resolvedMethod,
      idempotencyKey: dto.idempotencyKey,
      strategyPayload: dto,
      rawKioskKey,
      location: dto.location,
      evidenceImageUrl: dto.evidenceImageUrl,
      requestedEventType: dto.eventType,
    });
  }

  // ───────────────────────── A3: Đồng bộ Lô Chấm công Ngoại tuyến ─────────────────────────

  async syncOfflineBatch(
    dto: SyncOfflineBatchDto,
    rawKioskKey: string | undefined,
  ): Promise<SyncOfflineBatchResultView> {
    const kiosk = await this.biometricService.authenticateKiosk(
      dto.kioskId,
      rawKioskKey,
    );

    const [branch, tenantOverview] = await Promise.all([
      this.tenantService.getActiveBranchOrThrow(kiosk.tenantId, kiosk.branchId),
      this.tenantService.getSettings(kiosk.tenantId),
    ]);

    const sortedEvents = [...dto.events].sort((a, b) => {
      if (a.deviceSequence !== b.deviceSequence) {
        return a.deviceSequence - b.deviceSequence;
      }
      return (
        new Date(a.occurredAt).getTime() - new Date(b.occurredAt).getTime()
      );
    });

    const serverNow = nowUtc();
    const maxFutureMs =
      serverNow.getTime() + MAX_OFFLINE_FUTURE_SKEW_MINUTES * 60_000;
    const minPastMs =
      serverNow.getTime() - MAX_OFFLINE_SYNC_AGE_DAYS * 86_400_000;

    const results: OfflineSyncItemResult[] = [];
    const affectedSummaries = new Map<
      string,
      RecalculateDailySummaryJobData
    >();

    let acceptedCount = 0;
    let duplicateCount = 0;
    let rejectedCount = 0;

    for (const item of sortedEvents) {
      const outcome = await this.processSingleOfflineEvent({
        item,
        tenantId: kiosk.tenantId,
        kioskId: kiosk.id,
        branch,
        autoClockoutHours: tenantOverview.settings.autoClockoutHours,
        serverNow,
        minPastMs,
        maxFutureMs,
      });

      results.push(outcome.result);

      if (outcome.result.status === 'accepted' && outcome.summaryTarget) {
        acceptedCount += 1;
        const targetKey = `${outcome.summaryTarget.employeeId}:${outcome.summaryTarget.dateYmd}:${outcome.summaryTarget.shiftId ?? 'adhoc'}`;
        affectedSummaries.set(targetKey, outcome.summaryTarget);
      } else if (outcome.result.status === 'duplicate_ignored') {
        duplicateCount += 1;
      } else {
        rejectedCount += 1;
      }
    }

    await this.biometricService.touchKioskLastSeen(kiosk.id, serverNow);

    for (const target of affectedSummaries.values()) {
      await this.enqueueSummaryRecalculation(target);
    }

    return {
      kioskId: kiosk.id,
      total: sortedEvents.length,
      acceptedCount,
      duplicateCount,
      rejectedCount,
      results,
    };
  }

  // ───────────────────────── A5: Tra cứu Nhật ký Sự kiện Gốc ─────────────────────────

  async listAttendanceEvents(
    tenantId: string,
    actor: AuthenticatedUser,
    query: FilterAttendanceEventDto,
  ): Promise<PaginatedResult<AttendanceEventView>> {
    const isPrivileged = actor.branchRoles.some(
      (r) =>
        r.role === BranchRole.owner ||
        r.role === BranchRole.manager ||
        r.role === BranchRole.accountant,
    );

    let occurredRange: Prisma.DateTimeFilter | undefined;
    if (query.startDate || query.endDate) {
      const startUtc = query.startDate
        ? this.parseYmdStartUtc(query.startDate, 'startDate')
        : undefined;
      const endUtc = query.endDate
        ? this.parseYmdEndUtc(query.endDate, 'endDate')
        : undefined;

      if (startUtc && endUtc) {
        if (endUtc.getTime() < startUtc.getTime()) {
          throw new BusinessException(
            ErrorCode.ERR_VALIDATION,
            'endDate phải lớn hơn hoặc bằng startDate.',
          );
        }
        const diffDays =
          Math.floor((endUtc.getTime() - startUtc.getTime()) / 86_400_000) + 1;
        if (diffDays > MAX_EVENT_QUERY_DAYS) {
          throw new BusinessException(
            ErrorCode.ERR_VALIDATION,
            `Khoảng thời gian truy vấn không vượt quá ${MAX_EVENT_QUERY_DAYS} ngày.`,
          );
        }
      }

      occurredRange = {
        ...(startUtc ? { gte: startUtc } : {}),
        ...(endUtc ? { lte: endUtc } : {}),
      };
    }

    const where: Prisma.AttendanceEventWhereInput = {
      tenantId,
      ...(query.shiftId ? { shiftId: query.shiftId } : {}),
      ...(query.method ? { method: query.method } : {}),
      ...(query.eventType ? { eventType: query.eventType } : {}),
      ...(occurredRange ? { occurredAt: occurredRange } : {}),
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
          'Nhân viên chỉ được xem lịch sử sự kiện chấm công của chính mình.',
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
            'Bạn không có quyền xem sự kiện chấm công của chi nhánh này.',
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

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.attendanceEvent.count({ where }),
      this.prisma.attendanceEvent.findMany({
        where,
        orderBy: { occurredAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: {
          employee: {
            select: {
              id: true,
              employeeCode: true,
              fullName: true,
            },
          },
        },
      }),
    ]);

    return {
      items: rows,
      meta: PaginationMetaDto.create(total, query.page, query.limit),
    };
  }

  // ───────────────────────── Private Core Ingestion Pipeline ─────────────────────────

  private async executeOnlineCheckin(params: {
    method: AttendanceMethod;
    idempotencyKey: string;
    strategyPayload: unknown;
    rawKioskKey: string | undefined;
    location?: GeoLocationDto;
    evidenceImageUrl?: string;
    requestedEventType?: KioskAttendanceEventType;
  }): Promise<AttendanceCheckinResultView> {
    const duplicate = await this.prisma.attendanceEvent.findUnique({
      where: { idempotencyKey: params.idempotencyKey },
      select: { id: true },
    });

    if (duplicate) {
      throw new BusinessException(
        ErrorCode.ERR_IDEMPOTENCY_DUPLICATE,
        'Sự kiện chấm công bị trùng lặp khóa idempotencyKey.',
      );
    }

    const strategy = this.strategies.get(params.method);
    if (!strategy) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        `Phương thức chấm công "${params.method}" chưa được hỗ trợ.`,
      );
    }

    const verified = await strategy.verify(
      params.strategyPayload,
      params.rawKioskKey,
    );

    const [employee, branch, tenantOverview] = await Promise.all([
      this.employeeService.getActiveEmployeeOrThrow(
        verified.tenantId,
        verified.employeeId,
      ),
      this.tenantService.getActiveBranchOrThrow(
        verified.tenantId,
        verified.branchId,
      ),
      this.tenantService.getSettings(verified.tenantId),
    ]);

    // 1. Kiểm tra Rào địa lý GPS (Geofencing)
    const gpsDistanceMeters = this.verifyGeofenceOrThrow(
      branch,
      params.location,
    );

    // 2. Chống quẹt đúp 60 giây trên Redis (Double-Punch Cooldown)
    const cooldownKey = `attendance:cooldown:${verified.tenantId}:${employee.id}`;
    if (await this.redisService.exists(cooldownKey)) {
      throw new BusinessException(
        ErrorCode.ERR_TOO_MANY_REQUESTS,
        `Bạn vừa chấm công thành công cách đây ít giây. Vui lòng đợi tối thiểu ${ATTENDANCE_COOLDOWN_SECONDS} giây trước lượt chấm tiếp theo.`,
      );
    }

    // 3. Ghép ca, kiểm tra hỗ trợ liên chi nhánh, kiểm tra cửa sổ vào sớm & suy luận eventType
    const resolved = await this.resolveShiftAndEventType({
      tenantId: verified.tenantId,
      branch,
      employeeId: employee.id,
      employeeHomeBranchId: employee.branchId,
      timestampUtc: verified.occurredAt,
      autoClockoutHours: tenantOverview.settings.autoClockoutHours,
      requestedEventType: params.requestedEventType,
    });

    // 4. Kiểm tra kỳ công đã khóa sổ chưa
    await this.attendanceSummaryService.assertPeriodUnlocked(
      verified.tenantId,
      branch.id,
      resolved.businessDateYmd,
    );

    // 5. Ghi bất biến (Append-Only) vào attendance_events
    const createdEvent = await this.prisma.attendanceEvent.create({
      data: {
        tenantId: verified.tenantId,
        branchId: branch.id,
        employeeId: employee.id,
        shiftId: resolved.shift?.id ?? null,
        verificationLogId: verified.verificationLogId,
        eventType: resolved.eventType,
        method: verified.method,
        location: params.location
          ? {
              latitude: params.location.latitude,
              longitude: params.location.longitude,
            }
          : Prisma.JsonNull,
        evidenceImageUrl: params.evidenceImageUrl ?? null,
        idempotencyKey: params.idempotencyKey,
        occurredAt: verified.occurredAt,
        recordedAt: verified.occurredAt,
        payload: {
          kioskId: verified.kioskId,
          confidenceScore: verified.confidenceScore,
          gpsVerified: gpsDistanceMeters !== null,
          ...(gpsDistanceMeters !== null
            ? { gpsDistanceMeters: Math.round(gpsDistanceMeters) }
            : {}),
        },
      },
    });

    // 6. Đặt khóa Cooldown 60 giây & đẩy Job tính công ngày
    await this.redisService.set(
      cooldownKey,
      createdEvent.id,
      ATTENDANCE_COOLDOWN_SECONDS,
    );

    await this.enqueueSummaryRecalculation({
      tenantId: verified.tenantId,
      branchId: branch.id,
      employeeId: employee.id,
      dateYmd: resolved.businessDateYmd,
      shiftId: resolved.shift?.id ?? null,
    });

    return {
      eventId: createdEvent.id,
      tenantId: verified.tenantId,
      branchId: branch.id,
      employeeId: employee.id,
      employeeCode: employee.employeeCode,
      fullName: employee.fullName,
      shiftId: resolved.shift?.id ?? null,
      shiftName: resolved.shift?.shiftTemplate?.name ?? null,
      businessDate: resolved.businessDateYmd,
      eventType: resolved.eventType,
      method: verified.method,
      confidenceScore: verified.confidenceScore,
      occurredAt: verified.occurredAt,
      localTime: toBranchTime(verified.occurredAt, branch.timezone).format(
        'YYYY-MM-DD HH:mm:ss',
      ),
    };
  }

  private async processSingleOfflineEvent(params: {
    item: OfflineAttendanceEventItemDto;
    tenantId: string;
    kioskId: string;
    branch: Branch;
    autoClockoutHours: number;
    serverNow: Date;
    minPastMs: number;
    maxFutureMs: number;
  }): Promise<{
    result: OfflineSyncItemResult;
    summaryTarget?: RecalculateDailySummaryJobData;
  }> {
    const { item, tenantId, branch } = params;

    const existing = await this.prisma.attendanceEvent.findUnique({
      where: { idempotencyKey: item.idempotencyKey },
      select: { id: true, eventType: true },
    });

    if (existing) {
      return {
        result: {
          idempotencyKey: item.idempotencyKey,
          deviceSequence: item.deviceSequence,
          status: 'duplicate_ignored',
          eventId: existing.id,
          eventType: existing.eventType,
        },
      };
    }

    const occurredAt = new Date(item.occurredAt);
    const occurredMs = occurredAt.getTime();
    if (
      Number.isNaN(occurredMs) ||
      occurredMs > params.maxFutureMs ||
      occurredMs < params.minPastMs
    ) {
      return {
        result: {
          idempotencyKey: item.idempotencyKey,
          deviceSequence: item.deviceSequence,
          status: 'rejected',
          errorCode: ErrorCode.ERR_VALIDATION,
          message:
            'Thời điểm occurredAt của sự kiện ngoại tuyến vượt quá giới hạn lệch đồng hồ hoặc quá hạn lưu trữ.',
        },
      };
    }

    try {
      const employee = await this.employeeService.getActiveEmployeeOrThrow(
        tenantId,
        item.employeeId,
      );

      const gpsDistanceMeters = this.verifyGeofenceOrThrow(
        branch,
        item.location,
      );

      const resolved = await this.resolveShiftAndEventType({
        tenantId,
        branch,
        employeeId: employee.id,
        employeeHomeBranchId: employee.branchId,
        timestampUtc: occurredAt,
        autoClockoutHours: params.autoClockoutHours,
        requestedEventType: item.eventType,
      });

      await this.attendanceSummaryService.assertPeriodUnlocked(
        tenantId,
        branch.id,
        resolved.businessDateYmd,
      );

      const created = await this.prisma.attendanceEvent.create({
        data: {
          tenantId,
          branchId: branch.id,
          employeeId: employee.id,
          shiftId: resolved.shift?.id ?? null,
          verificationLogId: null,
          eventType: resolved.eventType,
          method: item.method,
          location: item.location
            ? {
                latitude: item.location.latitude,
                longitude: item.location.longitude,
              }
            : Prisma.JsonNull,
          evidenceImageUrl: item.evidenceImageUrl ?? null,
          idempotencyKey: item.idempotencyKey,
          occurredAt,
          recordedAt: params.serverNow,
          payload: {
            offlineSynced: true,
            kioskId: params.kioskId,
            deviceSequence: item.deviceSequence,
            gpsVerified: gpsDistanceMeters !== null,
            ...(gpsDistanceMeters !== null
              ? { gpsDistanceMeters: Math.round(gpsDistanceMeters) }
              : {}),
          },
        },
      });

      return {
        result: {
          idempotencyKey: item.idempotencyKey,
          deviceSequence: item.deviceSequence,
          status: 'accepted',
          eventId: created.id,
          eventType: created.eventType,
          businessDate: resolved.businessDateYmd,
        },
        summaryTarget: {
          tenantId,
          branchId: branch.id,
          employeeId: employee.id,
          dateYmd: resolved.businessDateYmd,
          shiftId: resolved.shift?.id ?? null,
        },
      };
    } catch (error) {
      if (error instanceof BusinessException) {
        return {
          result: {
            idempotencyKey: item.idempotencyKey,
            deviceSequence: item.deviceSequence,
            status: 'rejected',
            errorCode: error.errorCode,
            message: error.message,
          },
        };
      }
      throw error;
    }
  }

  private async resolveShiftAndEventType(params: {
    tenantId: string;
    branch: Branch;
    employeeId: string;
    employeeHomeBranchId: string;
    timestampUtc: Date;
    autoClockoutHours: number;
    requestedEventType?: KioskAttendanceEventType;
  }): Promise<{
    shift: (Shift & { shiftTemplate: ShiftTemplate | null }) | null;
    eventType: AttendanceEventType;
    businessDateYmd: string;
  }> {
    const matchedShift =
      await this.shiftService.findMatchingShiftForAttendance({
        tenantId: params.tenantId,
        branchId: params.branch.id,
        employeeId: params.employeeId,
        timestampUtc: params.timestampUtc,
      });

    if (params.employeeHomeBranchId !== params.branch.id && !matchedShift) {
      throw new BusinessException(
        ErrorCode.ERR_FORBIDDEN_ROLE,
        'Nhân sự thuộc biên chế chi nhánh khác và hiện không có ca làm việc hỗ trợ nào tại chi nhánh này.',
      );
    }

    if (matchedShift) {
      const priorShiftEvents = await this.prisma.attendanceEvent.findMany({
        where: {
          tenantId: params.tenantId,
          employeeId: params.employeeId,
          shiftId: matchedShift.id,
          occurredAt: { lte: params.timestampUtc },
          eventType: { not: AttendanceEventType.manager_adjust },
        },
        orderBy: [{ occurredAt: 'asc' }, { recordedAt: 'asc' }],
        select: { eventType: true },
      });

      const eventType = this.inferNextEventType(
        priorShiftEvents.map((e) => e.eventType),
        params.requestedEventType,
      );

      if (eventType === AttendanceEventType.check_in) {
        const minutesBeforeStart =
          (matchedShift.startTime.getTime() - params.timestampUtc.getTime()) /
          60_000;
        if (minutesBeforeStart > EARLY_CHECKIN_MAX_MINUTES) {
          throw new BusinessException(
            ErrorCode.ERR_VALIDATION,
            `Chưa tới khung giờ mở chấm công vào ca (cho phép sớm tối đa ${EARLY_CHECKIN_MAX_MINUTES} phút trước giờ bắt đầu ca).`,
          );
        }
      }

      const businessDateYmd = toBranchTime(
        matchedShift.startTime,
        params.branch.timezone,
      ).format('YYYY-MM-DD');

      return {
        shift: matchedShift,
        eventType,
        businessDateYmd,
      };
    }

    // Trường hợp không khớp ca trong cửa sổ hiện tại (nhân sự thuộc đúng chi nhánh gốc)
    const sessionWindowStart = new Date(
      params.timestampUtc.getTime() - params.autoClockoutHours * 3_600_000,
    );

    const recentAdhocEvents = await this.prisma.attendanceEvent.findMany({
      where: {
        tenantId: params.tenantId,
        branchId: params.branch.id,
        employeeId: params.employeeId,
        shiftId: null,
        occurredAt: {
          gte: sessionWindowStart,
          lte: params.timestampUtc,
        },
        eventType: { not: AttendanceEventType.manager_adjust },
      },
      orderBy: [{ occurredAt: 'asc' }, { recordedAt: 'asc' }],
      select: { eventType: true, occurredAt: true },
    });

    const hasOpenAdhocSession = this.hasUnclosedCheckIn(
      recentAdhocEvents.map((e) => e.eventType),
    );

    if (!hasOpenAdhocSession) {
      const localEndOfDay = dayjs
        .utc(params.timestampUtc)
        .tz(params.branch.timezone || DEFAULT_TIMEZONE)
        .endOf('day')
        .utc()
        .toDate();

      const upcomingShift =
        await this.shiftService.findUpcomingShiftForEmployeeOnBranch({
          tenantId: params.tenantId,
          branchId: params.branch.id,
          employeeId: params.employeeId,
          afterUtc: params.timestampUtc,
          untilUtc: localEndOfDay,
        });

      if (upcomingShift) {
        const startLocalHm = toBranchTime(
          upcomingShift.startTime,
          params.branch.timezone,
        ).format('HH:mm');
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          `Chưa tới khung giờ mở chấm công vào ca (ca của bạn bắt đầu lúc ${startLocalHm}, chỉ cho phép chấm sớm tối đa ${EARLY_CHECKIN_MAX_MINUTES} phút).`,
        );
      }
    }

    const eventType = this.inferNextEventType(
      hasOpenAdhocSession ? recentAdhocEvents.map((e) => e.eventType) : [],
      params.requestedEventType,
    );

    const openFirstCheckIn = hasOpenAdhocSession
      ? recentAdhocEvents.find(
          (e) => e.eventType === AttendanceEventType.check_in,
        )?.occurredAt
      : undefined;

    const businessDateYmd = toBranchTime(
      openFirstCheckIn ?? params.timestampUtc,
      params.branch.timezone,
    ).format('YYYY-MM-DD');

    return {
      shift: null,
      eventType,
      businessDateYmd,
    };
  }

  private inferNextEventType(
    priorTypes: AttendanceEventType[],
    requested?: KioskAttendanceEventType,
  ): AttendanceEventType {
    const lastType =
      priorTypes.length > 0 ? priorTypes[priorTypes.length - 1] : undefined;

    if (!lastType) {
      if (
        requested &&
        requested !== AttendanceEventType.check_in
      ) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          'Bạn chưa chấm công Vào ca (check_in) nên chưa thể ghi nhận sự kiện Ra ca hoặc Nghỉ giữa ca.',
        );
      }
      return AttendanceEventType.check_in;
    }

    if (
      lastType === AttendanceEventType.check_in ||
      lastType === AttendanceEventType.break_end
    ) {
      if (requested === AttendanceEventType.break_start) {
        return AttendanceEventType.break_start;
      }
      if (requested === AttendanceEventType.break_end) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          'Bạn chưa bấm Bắt đầu nghỉ giữa ca (break_start).',
        );
      }
      return AttendanceEventType.check_out;
    }

    if (lastType === AttendanceEventType.break_start) {
      if (requested === AttendanceEventType.check_out) {
        return AttendanceEventType.check_out;
      }
      return AttendanceEventType.break_end;
    }

    // lastType === check_out: Nếu quẹt bổ sung lúc ra về muộn hơn trong cùng ca -> cập nhật check_out mới nhất
    if (requested === AttendanceEventType.check_in) {
      return AttendanceEventType.check_in;
    }
    return AttendanceEventType.check_out;
  }

  private hasUnclosedCheckIn(priorTypes: AttendanceEventType[]): boolean {
    if (priorTypes.length === 0) {
      return false;
    }
    const lastType = priorTypes[priorTypes.length - 1];
    return (
      lastType === AttendanceEventType.check_in ||
      lastType === AttendanceEventType.break_start ||
      lastType === AttendanceEventType.break_end
    );
  }

  private verifyGeofenceOrThrow(
    branch: Branch,
    location?: GeoLocationDto,
  ): number | null {
    if (!location || !branch.coordinates) {
      return null;
    }

    const coords = this.parseBranchCoordinates(branch.coordinates);
    if (!coords) {
      return null;
    }

    const distanceMeters = this.calculateHaversineMeters(
      coords.latitude,
      coords.longitude,
      location.latitude,
      location.longitude,
    );

    if (distanceMeters > GEOFENCE_MAX_RADIUS_METERS) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        `Tọa độ thiết bị chấm công cách chi nhánh ${Math.round(distanceMeters)}m, vượt quá bán kính địa lý cho phép (${GEOFENCE_MAX_RADIUS_METERS}m).`,
      );
    }

    return distanceMeters;
  }

  private parseBranchCoordinates(
    raw: Prisma.JsonValue,
  ): { latitude: number; longitude: number } | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return null;
    }
    const record = raw as Record<string, unknown>;
    const lat = record.latitude;
    const lon = record.longitude;
    if (
      typeof lat === 'number' &&
      Number.isFinite(lat) &&
      typeof lon === 'number' &&
      Number.isFinite(lon)
    ) {
      return { latitude: lat, longitude: lon };
    }
    return null;
  }

  private calculateHaversineMeters(
    lat1: number,
    lon1: number,
    lat2: number,
    lon2: number,
  ): number {
    const toRad = (deg: number): number => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) *
        Math.cos(toRad(lat2)) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return EARTH_RADIUS_METERS * c;
  }

  private async enqueueSummaryRecalculation(
    payload: RecalculateDailySummaryJobData,
  ): Promise<void> {
    try {
      await this.summaryQueue.add(
        JOB_NAMES.RECALCULATE_DAILY_SUMMARY,
        payload,
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown queue error';
      this.logger.warn(
        `BullMQ enqueue failed (${msg}), falling back to inline summary calculation.`,
      );
      await this.attendanceSummaryService.recalculateDailySummary(payload);
    }
  }

  private parseYmdStartUtc(ymd: string, label: string): Date {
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

  private parseYmdEndUtc(ymd: string, label: string): Date {
    const start = this.parseYmdStartUtc(ymd, label);
    return new Date(start.getTime() + 86_399_999);
  }
}
