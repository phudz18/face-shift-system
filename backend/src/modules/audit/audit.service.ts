import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import {
  AuditAction,
  Prisma,
  type AuditLog,
} from '@prisma/client';
import {
  BusinessException,
  ErrorCode,
} from '../../common/constants/error-codes.constant.js';
import { TenantContext } from '../../common/context/tenant-context.js';
import type { PaginatedResult } from '../../common/dto/api-response.dto.js';
import { PaginationMetaDto } from '../../common/dto/pagination-meta.dto.js';
import type { PaginationDto } from '../../common/dto/pagination.dto.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import {
  AuthService,
  type AuditActorSummary,
} from '../auth/auth.service.js';
import type { FilterAuditLogDto } from './dto/filter-audit-log.dto.js';

const MAX_AUDIT_QUERY_DAYS = 92;
const REDACTED_MASK = '[REDACTED]';
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const SENSITIVE_FIELD_KEYS = new Set<string>([
  'password',
  'passwordhash',
  'password_hash',
  'apikey',
  'api_key',
  'apikeyhash',
  'api_key_hash',
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'refreshtokenhash',
  'refresh_token_hash',
  'idtoken',
  'id_token',
  'googlesubject',
  'google_subject',
  'descriptor',
  'secret',
]);

export interface RecordAuditLogParams {
  tenantId?: string;
  actorId?: string;
  action: AuditAction;
  targetTable: string;
  targetId: string;
  oldValues?: Record<string, unknown> | null;
  newValues?: Record<string, unknown> | null;
  ipAddress?: string | null;
}

export interface AuditLogView {
  id: string;
  tenantId: string;
  actorId: string;
  actor: AuditActorSummary | null;
  action: AuditAction;
  targetTable: string;
  targetId: string;
  oldValues: Prisma.JsonValue;
  newValues: Prisma.JsonValue;
  ipAddress: string | null;
  createdAt: Date;
}

@Injectable()
export class AuditService implements OnModuleInit {
  private readonly logger = new Logger(AuditService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly authService: AuthService,
  ) {}

  onModuleInit(): void {
    this.authService.registerAuditHook((params) => this.record(params));
  }

  // ───────────────────────── AU1: Ghi Nhật ký Kiểm toán Bất biến (Append-Only) ─────────────────────────

  async record(
    params: RecordAuditLogParams,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const tenantId = params.tenantId ?? TenantContext.getTenantId();
    const actorId = params.actorId ?? TenantContext.getUserId();

    if (!tenantId || !actorId) {
      return;
    }

    if (!UUID_REGEX.test(params.targetId)) {
      this.logger.warn(
        `Skipped audit log for table=${params.targetTable}: targetId="${params.targetId}" is not a valid UUID.`,
      );
      return;
    }

    const ipAddress =
      params.ipAddress !== undefined
        ? params.ipAddress
        : (TenantContext.getIpAddress() ?? null);

    const sanitizedOld = params.oldValues
      ? (this.sanitizeValue(params.oldValues) as Prisma.InputJsonObject)
      : Prisma.JsonNull;

    const sanitizedNew = params.newValues
      ? (this.sanitizeValue(params.newValues) as Prisma.InputJsonObject)
      : Prisma.JsonNull;

    const data: Prisma.AuditLogUncheckedCreateInput = {
      tenantId,
      actorId,
      action: params.action,
      targetTable: params.targetTable.trim().toLowerCase().slice(0, 100),
      targetId: params.targetId,
      oldValues: sanitizedOld,
      newValues: sanitizedNew,
      ipAddress: ipAddress ? ipAddress.slice(0, 64) : null,
    };

    if (tx) {
      await tx.auditLog.create({ data });
      return;
    }

    try {
      await this.prisma.auditLog.create({ data });
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown audit error';
      this.logger.warn(
        `Audit log write skipped (${params.action} ${params.targetTable}:${params.targetId}): ${msg}`,
      );
    }
  }

  // ───────────────────────── AU2: Tra cứu & Lọc Nhật ký Kiểm toán Toàn Công ty ─────────────────────────

  async listAuditLogs(
    tenantId: string,
    query: FilterAuditLogDto,
  ): Promise<PaginatedResult<AuditLogView>> {
    let createdAtFilter: Prisma.DateTimeFilter | undefined;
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
        if (diffDays > MAX_AUDIT_QUERY_DAYS) {
          throw new BusinessException(
            ErrorCode.ERR_VALIDATION,
            `Khoảng thời gian truy vấn nhật ký kiểm toán không vượt quá ${MAX_AUDIT_QUERY_DAYS} ngày.`,
          );
        }
      }

      createdAtFilter = {
        ...(startUtc ? { gte: startUtc } : {}),
        ...(endUtc ? { lte: endUtc } : {}),
      };
    }

    const search = query.search?.trim();
    const where: Prisma.AuditLogWhereInput = {
      tenantId,
      ...(query.actorId ? { actorId: query.actorId } : {}),
      ...(query.targetTable ? { targetTable: query.targetTable } : {}),
      ...(query.targetId ? { targetId: query.targetId } : {}),
      ...(query.action ? { action: query.action } : {}),
      ...(createdAtFilter ? { createdAt: createdAtFilter } : {}),
      ...(search
        ? {
            OR: [
              { targetTable: { contains: search, mode: 'insensitive' } },
              { ipAddress: { contains: search, mode: 'insensitive' } },
              {
                actor: {
                  email: { contains: search, mode: 'insensitive' },
                },
              },
            ],
          }
        : {}),
    };

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
    ]);

    const items = await this.attachActorSummaries(tenantId, rows);
    return {
      items,
      meta: PaginationMetaDto.create(total, query.page, query.limit),
    };
  }

  // ───────────────────────── AU3: Dòng thời gian Đối tượng & Chi tiết Log ─────────────────────────

  async listTargetTimeline(
    tenantId: string,
    targetTable: string,
    targetId: string,
    query: PaginationDto,
  ): Promise<PaginatedResult<AuditLogView>> {
    const normalizedTable = targetTable.trim().toLowerCase();
    const where: Prisma.AuditLogWhereInput = {
      tenantId,
      targetTable: normalizedTable,
      targetId,
    };

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
    ]);

    const items = await this.attachActorSummaries(tenantId, rows);
    return {
      items,
      meta: PaginationMetaDto.create(total, query.page, query.limit),
    };
  }

  async getAuditLogDetail(
    tenantId: string,
    auditLogId: string,
  ): Promise<AuditLogView> {
    const row = await this.prisma.auditLog.findFirst({
      where: {
        id: auditLogId,
        tenantId,
      },
    });

    if (!row) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy bản ghi nhật ký kiểm toán.',
      );
    }

    const [enriched] = await this.attachActorSummaries(tenantId, [row]);
    return enriched!;
  }

  // ───────────────────────── Private Redaction & Helpers ─────────────────────────

  private async attachActorSummaries(
    tenantId: string,
    rows: AuditLog[],
  ): Promise<AuditLogView[]> {
    if (rows.length === 0) {
      return [];
    }

    const actorMap = await this.authService.resolveActorSummariesByIds(
      tenantId,
      rows.map((r) => r.actorId),
    );

    return rows.map((row) => ({
      id: row.id,
      tenantId: row.tenantId,
      actorId: row.actorId,
      actor: actorMap.get(row.actorId) ?? null,
      action: row.action,
      targetTable: row.targetTable,
      targetId: row.targetId,
      oldValues: row.oldValues,
      newValues: row.newValues,
      ipAddress: row.ipAddress,
      createdAt: row.createdAt,
    }));
  }

  private sanitizeValue(value: unknown, depth = 0): unknown {
    if (depth > 8 || value === null || value === undefined) {
      return null;
    }

    if (value instanceof Date) {
      return value.toISOString();
    }

    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      return value;
    }

    if (Array.isArray(value)) {
      return value.map((item) => this.sanitizeValue(item, depth + 1));
    }

    if (typeof value === 'object') {
      // Xử lý an toàn đối tượng Prisma.Decimal
      const maybeDecimal = value as { toFixed?: (digits: number) => string };
      if (
        typeof maybeDecimal.toFixed === 'function' &&
        value.constructor?.name === 'Decimal'
      ) {
        return Number(value);
      }

      const record = value as Record<string, unknown>;
      const cleaned: Record<string, unknown> = {};

      for (const [key, rawVal] of Object.entries(record)) {
        if (rawVal === undefined) {
          continue;
        }
        if (SENSITIVE_FIELD_KEYS.has(key.toLowerCase())) {
          cleaned[key] = REDACTED_MASK;
        } else {
          cleaned[key] = this.sanitizeValue(rawVal, depth + 1);
        }
      }

      return cleaned;
    }

    if (typeof value === 'bigint') {
      return value.toString();
    }

    return null;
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
