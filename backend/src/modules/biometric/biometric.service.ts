import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import {
  AuditAction,
  BranchRole,
  Prisma,
  VerificationResult,
  type BiometricConsent,
  type Kiosk,
} from '@prisma/client';
import {
  BusinessException,
  ErrorCode,
} from '../../common/constants/error-codes.constant.js';
import {
  KIOSK_PAIRING_TTL_MINUTES,
  KIOSK_PAIR_LOCK_SECONDS,
  KIOSK_PAIR_MAX_ATTEMPTS,
  MIN_FACE_SELF_CONSISTENCY_SCORE,
} from '../../common/constants/system.constant.js';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator.js';
import type { PaginatedResult } from '../../common/dto/api-response.dto.js';
import { PaginationMetaDto } from '../../common/dto/pagination-meta.dto.js';
import { nowUtc } from '../../common/utils/date-time.util.js';
import { sha256Hex } from '../../common/utils/hash.util.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import { VectorHelper } from '../../core/database/vector.helper.js';
import { RedisService } from '../../core/redis/redis.service.js';
import { AuditService } from '../audit/audit.service.js';
import { AUDIT_TABLES } from '../audit/dto/filter-audit-log.dto.js';
import { EmployeeService } from '../employee/employee.service.js';
import {
  TenantService,
  type TenantSettingsView,
} from '../tenant/tenant.service.js';
import type {
  EnrollFaceDto,
  GrantBiometricConsentDto,
} from './dto/enroll-face.dto.js';
import type {
  CreatePairingTokenDto,
  FilterKioskDto,
  PairKioskDto,
  UpdateKioskStatusDto,
} from './dto/pair-kiosk.dto.js';
import type { VerifyFaceDto } from './dto/verify-face.dto.js';

export interface BiometricSampleMetadata {
  id: string;
  angleLabel: string;
  modelVersion: string;
  createdAt: Date;
}

export interface EmployeeBiometricStatusView {
  employeeId: string;
  hasActiveConsent: boolean;
  consentedAt: Date | null;
  revokedAt: Date | null;
  totalSamples: number;
  enrolledAngles: string[];
  samples: BiometricSampleMetadata[];
}

export interface BiometricEraseResult {
  employeeId: string;
  deletedSamplesCount: number;
  deletedAt: Date;
}

export interface PairingTokenView {
  tokenCode: string;
  branchId: string;
  expiresAt: Date;
}

export interface KioskView {
  id: string;
  tenantId: string;
  branchId: string;
  deviceName: string;
  deviceCode: string;
  status: string;
  lastSeenAt: Date | null;
  createdAt: Date;
}

export interface PairedKioskResult {
  kiosk: KioskView;
  apiKey: string;
  settings: TenantSettingsView;
}

export interface KioskHeartbeatResult {
  kioskId: string;
  branchId: string;
  status: string;
  lastSeenAt: Date;
  faceMatchThreshold: number;
  maxFaceRetries: number;
  serverTimeUtc: string;
}

export interface VerifiedFaceMatch {
  verificationLogId: string;
  tenantId: string;
  branchId: string;
  kioskId: string;
  employeeId: string;
  employeeHomeBranchId: string;
  employeeCode: string;
  fullName: string;
  confidenceScore: number;
  threshold: number;
  occurredAt: Date;
}

const DEFAULT_ERASURE_REASON =
  'Nhân sự hoặc quản trị viên yêu cầu xóa dữ liệu sinh trắc học';

@Injectable()
export class BiometricService implements OnModuleInit {
  private readonly logger = new Logger(BiometricService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly vectorHelper: VectorHelper,
    private readonly redisService: RedisService,
    private readonly tenantService: TenantService,
    private readonly employeeService: EmployeeService,
    private readonly auditService: AuditService,
  ) {}

  onModuleInit(): void {
    this.tenantService.registerBranchCloseGuard(async (tenantId, branchId) => {
      const activeKiosks = await this.prisma.kiosk.count({
        where: { tenantId, branchId, deletedAt: null },
      });
      if (activeKiosks > 0) {
        throw new BusinessException(
          ErrorCode.ERR_VALIDATION,
          'Không thể đóng chi nhánh khi vẫn còn thiết bị Kiosk đang được ghép đôi. Vui lòng gỡ thiết bị trước.',
        );
      }
    });
  }

  async touchKioskLastSeen(kioskId: string, seenAt: Date): Promise<void> {
    await this.prisma.kiosk.update({
      where: { id: kioskId },
      data: { lastSeenAt: seenAt },
    });
  }

  // ───────────────────────── B1: Đồng thuận Sinh trắc học ─────────────────────────

  async grantConsent(
    tenantId: string,
    actor: AuthenticatedUser,
    dto: GrantBiometricConsentDto,
  ): Promise<BiometricConsent> {
    const employee = await this.employeeService.getActiveEmployeeOrThrow(
      tenantId,
      dto.employeeId,
    );
    this.assertSelfOrBranchManager(actor, employee.id, employee.branchId);

    const existing = await this.prisma.biometricConsent.findUnique({
      where: { employeeId: employee.id },
    });

    if (existing && existing.revokedAt === null) {
      return existing;
    }

    const now = nowUtc();
    return this.prisma.biometricConsent.upsert({
      where: { employeeId: employee.id },
      update: {
        consentedAt: now,
        revokedAt: null,
      },
      create: {
        tenantId,
        employeeId: employee.id,
        consentedAt: now,
        revokedAt: null,
      },
    });
  }

  // ───────────────────────── B2: Đăng ký Mẫu mặt 512 chiều ─────────────────────────

  async enrollFace(
    tenantId: string,
    actor: AuthenticatedUser,
    dto: EnrollFaceDto,
  ): Promise<EmployeeBiometricStatusView> {
    const employee = await this.employeeService.getActiveEmployeeOrThrow(
      tenantId,
      dto.employeeId,
    );

    // Siết quyền: chỉ owner hoặc manager của chi nhánh mới được đăng ký/thay đổi mẫu mặt
    this.employeeService.assertEmployeeInBranchScope(actor, employee.branchId, [
      BranchRole.owner,
      BranchRole.manager,
    ]);

    const consent = await this.prisma.biometricConsent.findFirst({
      where: {
        tenantId,
        employeeId: employee.id,
        revokedAt: null,
      },
    });

    if (!consent) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Nhân sự chưa xác nhận đồng thuận thu thập dữ liệu sinh trắc học (GDPR / NĐ 13).',
      );
    }

    // Kiểm tra tính hợp lệ và norm > 0 trước khi truy vấn
    this.vectorHelper.formatVectorLiteral(dto.descriptor);

    const modelVersion = dto.modelVersion ?? 'mobilefacenet_v1';
    const overview = await this.tenantService.getSettings(tenantId);
    const threshold = overview.settings.faceMatchThreshold;

    // Chốt chặn 1: Chống đăng ký 1 khuôn mặt sang 2 hồ sơ nhân sự khác nhau trong cùng công ty
    const duplicate =
      await this.vectorHelper.findDuplicateFaceOnOtherEmployee({
        tenantId,
        excludeEmployeeId: employee.id,
        descriptor: dto.descriptor,
        modelVersion,
        threshold,
      });

    if (duplicate) {
      throw new BusinessException(
        ErrorCode.ERR_CONFLICT,
        `Khuôn mặt này đã được đăng ký cho nhân sự ${duplicate.employeeCode} — ${duplicate.fullName} (độ khớp ${(duplicate.score * 100).toFixed(1)}%). Không thể đăng ký trùng sang hồ sơ khác.`,
      );
    }

    // Chốt chặn 2: Kiểm tra đồng nhất giữa các góc chụp của cùng 1 nhân sự (chống trộn mặt 2 người)
    const consistencyScore =
      await this.vectorHelper.getMaxSelfConsistencyScore({
        tenantId,
        employeeId: employee.id,
        excludeAngleLabel: dto.angleLabel,
        modelVersion,
        descriptor: dto.descriptor,
      });

    if (
      consistencyScore !== null &&
      consistencyScore < MIN_FACE_SELF_CONSISTENCY_SCORE
    ) {
      throw new BusinessException(
        ErrorCode.ERR_VALIDATION,
        'Mẫu góc mặt vừa chụp lệch quá xa so với khuôn mặt gốc của nhân sự này. Vui lòng chụp lại khi chỉ có 1 người trong khung hình.',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.faceEmbeddingSample.deleteMany({
        where: {
          tenantId,
          employeeId: employee.id,
          angleLabel: dto.angleLabel,
        },
      });

      await this.vectorHelper.insertFaceEmbedding(
        {
          tenantId,
          employeeId: employee.id,
          descriptor: dto.descriptor,
          angleLabel: dto.angleLabel,
          modelVersion,
        },
        tx,
      );
    });

    return this.getEmployeeBiometricStatus(tenantId, actor, employee.id);
  }

  // ───────────────────────── B3: Xem trạng thái Mẫu mặt ─────────────────────────

  async getEmployeeBiometricStatus(
    tenantId: string,
    actor: AuthenticatedUser,
    employeeId: string,
  ): Promise<EmployeeBiometricStatusView> {
    const employee = await this.employeeService.getEmployeeOrThrow(
      tenantId,
      employeeId,
    );
    this.assertSelfOrBranchManager(actor, employee.id, employee.branchId);

    const [consent, samples] = await Promise.all([
      this.prisma.biometricConsent.findFirst({
        where: { tenantId, employeeId: employee.id },
      }),
      this.prisma.faceEmbeddingSample.findMany({
        where: { tenantId, employeeId: employee.id },
        select: {
          id: true,
          angleLabel: true,
          modelVersion: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'asc' },
      }),
    ]);

    return {
      employeeId: employee.id,
      hasActiveConsent: Boolean(consent && consent.revokedAt === null),
      consentedAt: consent?.consentedAt ?? null,
      revokedAt: consent?.revokedAt ?? null,
      totalSamples: samples.length,
      enrolledAngles: samples.map((s) => s.angleLabel),
      samples,
    };
  }

  // ───────────────────────── B4 & B10: Thu hồi & Xóa vật lý (GDPR) ─────────────────────────

  async deleteEmployeeBiometrics(
    tenantId: string,
    actor: AuthenticatedUser,
    employeeId: string,
    reason?: string,
  ): Promise<BiometricEraseResult> {
    const employee = await this.employeeService.getEmployeeOrThrow(
      tenantId,
      employeeId,
    );
    this.assertSelfOrBranchManager(actor, employee.id, employee.branchId);

    return this.purgeEmployeeBiometrics(
      tenantId,
      employee.id,
      reason || DEFAULT_ERASURE_REASON,
      actor.userId,
    );
  }

  async purgeEmployeeBiometrics(
    tenantId: string,
    employeeId: string,
    reason: string = DEFAULT_ERASURE_REASON,
    performedBy?: string,
  ): Promise<BiometricEraseResult> {
    const deletedAt = nowUtc();

    const deletedSamplesCount = await this.prisma.$transaction(async (tx) => {
      const deleted = await tx.faceEmbeddingSample.deleteMany({
        where: { tenantId, employeeId },
      });

      await tx.biometricConsent.updateMany({
        where: {
          tenantId,
          employeeId,
          revokedAt: null,
        },
        data: { revokedAt: deletedAt },
      });

      await tx.biometricDeletionLog.create({
        data: {
          tenantId,
          employeeId,
          deletedAt,
          reason,
          performedBy: performedBy ?? null,
        },
      });

      return deleted.count;
    });

    this.logger.log(
      `Purged ${deletedSamplesCount} face samples for employeeId=${employeeId} tenantId=${tenantId}`,
    );

    return {
      employeeId,
      deletedSamplesCount,
      deletedAt,
    };
  }

  // ───────────────────────── B5 & B6: Ghép đôi Thiết bị Kiosk ─────────────────────────

  async createPairingToken(
    tenantId: string,
    actor: AuthenticatedUser,
    dto: CreatePairingTokenDto,
  ): Promise<PairingTokenView> {
    this.employeeService.assertEmployeeInBranchScope(actor, dto.branchId, [
      BranchRole.owner,
      BranchRole.manager,
    ]);
    await this.tenantService.getActiveBranchOrThrow(tenantId, dto.branchId);

    const now = nowUtc();
    const expiresAt = new Date(
      now.getTime() + KIOSK_PAIRING_TTL_MINUTES * 60_000,
    );
    const tokenCode = await this.generateUniquePairingCode(now);

    await this.prisma.kioskPairingToken.create({
      data: {
        tenantId,
        branchId: dto.branchId,
        tokenCode,
        expiresAt,
      },
    });

    return {
      tokenCode,
      branchId: dto.branchId,
      expiresAt,
    };
  }

  async pairKiosk(
    dto: PairKioskDto,
    ipAddress = 'unknown',
  ): Promise<PairedKioskResult> {
    const lockKey = `kiosk:pair-fail:${ipAddress}`;
    const rawFails = await this.redisService.get(lockKey);
    const failCount = rawFails ? Number.parseInt(rawFails, 10) : 0;

    if (failCount >= KIOSK_PAIR_MAX_ATTEMPTS) {
      throw new BusinessException(
        ErrorCode.ERR_TOO_MANY_REQUESTS,
        'Thiết bị đã nhập sai mã ghép đôi quá 5 lần. Vui lòng thử lại sau 5 phút.',
      );
    }

    const now = nowUtc();
    const token = await this.prisma.kioskPairingToken.findFirst({
      where: {
        tokenCode: dto.tokenCode,
        ...(dto.branchId ? { branchId: dto.branchId } : {}),
        usedAt: null,
        expiresAt: { gt: now },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!token) {
      await this.redisService.incrementWithWindow(
        lockKey,
        KIOSK_PAIR_LOCK_SECONDS,
      );
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Mã ghép đôi Kiosk không chính xác hoặc đã hết hạn.',
      );
    }

    await this.tenantService.getActiveBranchOrThrow(
      token.tenantId,
      token.branchId,
    );

    const deviceCode =
      dto.deviceCode ??
      `KIOSK_${randomBytes(4).toString('hex').toUpperCase()}`;
    await this.assertDeviceCodeAvailable(token.tenantId, deviceCode);

    const rawApiKey = `ksk_${randomBytes(32).toString('hex')}`;
    const apiKeyHash = sha256Hex(rawApiKey);

    const kiosk = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.kioskPairingToken.updateMany({
        where: { id: token.id, usedAt: null },
        data: { usedAt: now },
      });

      if (updated.count === 0) {
        throw new BusinessException(
          ErrorCode.ERR_UNAUTHORIZED,
          'Mã ghép đôi này vừa được sử dụng bởi thiết bị khác.',
        );
      }

      return tx.kiosk.create({
        data: {
          tenantId: token.tenantId,
          branchId: token.branchId,
          deviceName: dto.deviceName,
          deviceCode,
          apiKeyHash,
          status: 'active',
          lastSeenAt: now,
        },
      });
    });

    await this.redisService.del(lockKey);
    const tenantOverview = await this.tenantService.getSettings(token.tenantId);

    this.logger.log(
      `Paired new Kiosk id=${kiosk.id} code=${kiosk.deviceCode} branchId=${kiosk.branchId}`,
    );

    return {
      kiosk: this.toKioskView(kiosk),
      apiKey: rawApiKey,
      settings: tenantOverview.settings,
    };
  }

  // ───────────────────────── B7 & B10: Xác thực Kiosk & Heartbeat ─────────────────────────

  async authenticateKiosk(
    kioskId: string | undefined,
    rawApiKey: string | undefined,
  ): Promise<Kiosk> {
    if (!kioskId || !rawApiKey) {
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Thiếu thông tin định danh hoặc khóa xác thực của thiết bị Kiosk.',
      );
    }

    const kiosk = await this.prisma.kiosk.findFirst({
      where: {
        id: kioskId,
        deletedAt: null,
        status: 'active',
      },
    });

    if (!kiosk) {
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Thiết bị Kiosk không tồn tại hoặc đang bị vô hiệu hóa.',
      );
    }

    const incomingBuf = Buffer.from(sha256Hex(rawApiKey), 'hex');
    const storedBuf = Buffer.from(kiosk.apiKeyHash, 'hex');

    if (
      incomingBuf.length !== storedBuf.length ||
      !timingSafeEqual(incomingBuf, storedBuf)
    ) {
      throw new BusinessException(
        ErrorCode.ERR_UNAUTHORIZED,
        'Khóa xác thực Kiosk (X-Kiosk-Key) không hợp lệ.',
      );
    }

    return kiosk;
  }

  async heartbeatKiosk(
    kioskId: string | undefined,
    rawApiKey: string | undefined,
  ): Promise<KioskHeartbeatResult> {
    const kiosk = await this.authenticateKiosk(kioskId, rawApiKey);
    const now = nowUtc();

    const [updatedKiosk, overview] = await Promise.all([
      this.prisma.kiosk.update({
        where: { id: kiosk.id },
        data: { lastSeenAt: now },
      }),
      this.tenantService.getSettings(kiosk.tenantId),
    ]);

    return {
      kioskId: updatedKiosk.id,
      branchId: updatedKiosk.branchId,
      status: updatedKiosk.status,
      lastSeenAt: now,
      faceMatchThreshold: overview.settings.faceMatchThreshold,
      maxFaceRetries: overview.settings.maxFaceRetries,
      serverTimeUtc: now.toISOString(),
    };
  }

  // ───────────────────────── B8: Quản trị Kiosk trên Web Admin ─────────────────────────

  async listKiosks(
    tenantId: string,
    actor: AuthenticatedUser,
    query: FilterKioskDto,
  ): Promise<PaginatedResult<KioskView>> {
    const scope = this.employeeService.resolveAccessibleBranchIds(actor, [
      BranchRole.owner,
      BranchRole.manager,
    ]);

    if (scope !== 'ALL') {
      if (scope.length === 0) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Bạn không có quyền xem danh sách thiết bị Kiosk.',
        );
      }
      if (query.branchId && !scope.includes(query.branchId)) {
        throw new BusinessException(
          ErrorCode.ERR_FORBIDDEN_ROLE,
          'Bạn không có quyền xem thiết bị Kiosk của chi nhánh này.',
        );
      }
    }

    const search = query.search?.trim();
    const branchCondition: Prisma.KioskWhereInput['branchId'] = query.branchId
      ? query.branchId
      : scope === 'ALL'
        ? undefined
        : { in: scope };

    const where: Prisma.KioskWhereInput = {
      tenantId,
      deletedAt: null,
      ...(branchCondition ? { branchId: branchCondition } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(search
        ? {
            OR: [
              { deviceName: { contains: search, mode: 'insensitive' } },
              { deviceCode: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.kiosk.count({ where }),
      this.prisma.kiosk.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
    ]);

    return {
      items: rows.map((k) => this.toKioskView(k)),
      meta: PaginationMetaDto.create(total, query.page, query.limit),
    };
  }

  async updateKioskStatus(
    tenantId: string,
    actor: AuthenticatedUser,
    kioskId: string,
    dto: UpdateKioskStatusDto,
  ): Promise<KioskView> {
    const kiosk = await this.prisma.kiosk.findFirst({
      where: { id: kioskId, tenantId, deletedAt: null },
    });

    if (!kiosk) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy thiết bị Kiosk.',
      );
    }

    this.employeeService.assertEmployeeInBranchScope(actor, kiosk.branchId, [
      BranchRole.owner,
      BranchRole.manager,
    ]);

    const updated = await this.prisma.kiosk.update({
      where: { id: kiosk.id },
      data: { status: dto.status },
    });

    await this.auditService.record({
      tenantId,
      actorId: actor.userId,
      action: AuditAction.UPDATE,
      targetTable: AUDIT_TABLES.KIOSKS,
      targetId: kiosk.id,
      oldValues: { status: kiosk.status },
      newValues: { status: updated.status },
    });

    return this.toKioskView(updated);
  }

  async deleteKiosk(tenantId: string, kioskId: string): Promise<null> {
    const kiosk = await this.prisma.kiosk.findFirst({
      where: { id: kioskId, tenantId, deletedAt: null },
    });

    if (!kiosk) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy thiết bị Kiosk.',
      );
    }

    const deletedAt = nowUtc();
    await this.prisma.kiosk.update({
      where: { id: kiosk.id },
      data: {
        deletedAt,
        status: 'inactive',
      },
    });

    await this.auditService.record({
      tenantId,
      action: AuditAction.DELETE,
      targetTable: AUDIT_TABLES.KIOSKS,
      targetId: kiosk.id,
      oldValues: { deviceCode: kiosk.deviceCode, status: kiosk.status },
      newValues: { status: 'inactive', deletedAt },
    });

    return null;
  }

  // ───────────────────────── B9: Đối sánh Khuôn mặt bằng pgvector ─────────────────────────

  async verifyFaceFromKiosk(
    dto: VerifyFaceDto,
    rawApiKey: string | undefined,
  ): Promise<VerifiedFaceMatch> {
    const kiosk = await this.authenticateKiosk(dto.kioskId, rawApiKey);

    const duplicateLog = await this.prisma.faceVerificationLog.findUnique({
      where: { idempotencyKey: dto.idempotencyKey },
      select: { id: true },
    });
    if (duplicateLog) {
      throw new BusinessException(
        ErrorCode.ERR_IDEMPOTENCY_DUPLICATE,
        'Sự kiện nhận diện khuôn mặt bị trùng khóa idempotencyKey.',
      );
    }

    // Kiểm tra định dạng vector trước khi thực hiện truy vấn hoặc ghi log
    this.vectorHelper.formatVectorLiteral(dto.descriptor);

    const occurredAt = nowUtc();

    // Liveness thất bại -> commit log liveness_failed trước khi ném lỗi 400
    if (dto.livenessPassed === false) {
      await this.prisma.$transaction([
        this.prisma.faceVerificationLog.create({
          data: {
            tenantId: kiosk.tenantId,
            branchId: kiosk.branchId,
            kioskId: kiosk.id,
            employeeId: null,
            result: VerificationResult.liveness_failed,
            confidenceScore: 0,
            idempotencyKey: dto.idempotencyKey,
            occurredAt,
          },
        }),
        this.prisma.kiosk.update({
          where: { id: kiosk.id },
          data: { lastSeenAt: occurredAt },
        }),
      ]);

      throw new BusinessException(
        ErrorCode.ERR_FACE_LIVENESS_FAILED,
        'Phát hiện ảnh giả mạo (thất bại khi kiểm tra cử động thực thể sống).',
      );
    }

    const overview = await this.tenantService.getSettings(kiosk.tenantId);
    const threshold = overview.settings.faceMatchThreshold;

    const match = await this.vectorHelper.findClosestEmployeeByFace({
      tenantId: kiosk.tenantId,
      descriptor: dto.descriptor,
      threshold,
      modelVersion: dto.modelVersion,
    });

    const clampedScore = match
      ? Math.max(0, Math.min(1, Number(match.score.toFixed(4))))
      : 0;

    // Không khớp ngưỡng hoặc mơ hồ giữa 2 người quá giống nhau (Top-2 margin) -> commit log no_match trước khi ném lỗi 404
    if (!match || !match.matched) {
      await this.prisma.$transaction([
        this.prisma.faceVerificationLog.create({
          data: {
            tenantId: kiosk.tenantId,
            branchId: kiosk.branchId,
            kioskId: kiosk.id,
            employeeId: null,
            result: VerificationResult.no_match,
            confidenceScore: clampedScore,
            idempotencyKey: dto.idempotencyKey,
            occurredAt,
          },
        }),
        this.prisma.kiosk.update({
          where: { id: kiosk.id },
          data: { lastSeenAt: occurredAt },
        }),
      ]);

      throw new BusinessException(
        ErrorCode.ERR_FACE_NOT_MATCHED,
        match?.ambiguous
          ? 'Có hai nhân sự có khuôn mặt rất giống nhau cùng vượt ngưỡng. Vui lòng xác thực bằng mã PIN hoặc QR dự phòng.'
          : 'Không tìm thấy nhân viên khớp với khuôn mặt vừa quét.',
      );
    }

    const [verificationLog] = await this.prisma.$transaction([
      this.prisma.faceVerificationLog.create({
        data: {
          tenantId: kiosk.tenantId,
          branchId: kiosk.branchId,
          kioskId: kiosk.id,
          employeeId: match.employeeId,
          result: VerificationResult.matched,
          confidenceScore: clampedScore,
          idempotencyKey: dto.idempotencyKey,
          occurredAt,
        },
      }),
      this.prisma.kiosk.update({
        where: { id: kiosk.id },
        data: { lastSeenAt: occurredAt },
      }),
    ]);

    return {
      verificationLogId: verificationLog.id,
      tenantId: kiosk.tenantId,
      branchId: kiosk.branchId,
      kioskId: kiosk.id,
      employeeId: match.employeeId,
      employeeHomeBranchId: match.branchId,
      employeeCode: match.employeeCode,
      fullName: match.fullName,
      confidenceScore: clampedScore,
      threshold,
      occurredAt,
    };
  }

  // ───────────────────────── Helpers ─────────────────────────

  private assertSelfOrBranchManager(
    actor: AuthenticatedUser,
    employeeId: string,
    employeeBranchId: string,
  ): void {
    if (actor.employeeId === employeeId) {
      return;
    }

    this.employeeService.assertEmployeeInBranchScope(actor, employeeBranchId, [
      BranchRole.owner,
      BranchRole.manager,
    ]);
  }

  private async generateUniquePairingCode(now: Date): Promise<string> {
    for (let attempt = 0; attempt < 10; attempt++) {
      const code = String(randomInt(100_000, 1_000_000));
      const conflict = await this.prisma.kioskPairingToken.findFirst({
        where: {
          tokenCode: code,
          usedAt: null,
          expiresAt: { gt: now },
        },
        select: { id: true },
      });

      if (!conflict) {
        return code;
      }
    }

    throw new BusinessException(
      ErrorCode.ERR_INTERNAL_SERVER,
      'Không thể khởi tạo mã ghép đôi Kiosk duy nhất, vui lòng thử lại.',
    );
  }

  private async assertDeviceCodeAvailable(
    tenantId: string,
    deviceCode: string,
  ): Promise<void> {
    const existing = await this.prisma.kiosk.findFirst({
      where: { tenantId, deviceCode },
      select: { id: true, deletedAt: true },
    });

    if (existing) {
      throw new BusinessException(
        ErrorCode.ERR_CONFLICT,
        existing.deletedAt
          ? 'Mã thiết bị Kiosk này từng thuộc về một thiết bị đã gỡ bỏ, vui lòng chọn mã khác.'
          : 'Mã thiết bị Kiosk đã tồn tại trong hệ thống.',
      );
    }
  }

  private toKioskView(kiosk: Kiosk): KioskView {
    return {
      id: kiosk.id,
      tenantId: kiosk.tenantId,
      branchId: kiosk.branchId,
      deviceName: kiosk.deviceName,
      deviceCode: kiosk.deviceCode,
      status: kiosk.status,
      lastSeenAt: kiosk.lastSeenAt,
      createdAt: kiosk.createdAt,
    };
  }
}
