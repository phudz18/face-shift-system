import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import {
  BranchRole,
  Prisma,
  type Notification,
} from '@prisma/client';
import type { Job, Queue } from 'bullmq';
import {
  BusinessException,
  ErrorCode,
} from '../../common/constants/error-codes.constant.js';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator.js';
import type { PaginatedResult } from '../../common/dto/api-response.dto.js';
import { PaginationMetaDto } from '../../common/dto/pagination-meta.dto.js';
import { nowUtc } from '../../common/utils/date-time.util.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import {
  JOB_NAMES,
  QUEUE_NAMES,
} from '../../core/queue/queue.constant.js';
import { AuthService } from '../auth/auth.service.js';
import type { FilterNotificationDto } from './dto/filter-notification.dto.js';
import {
  NotificationGateway,
  type NotificationPushView,
} from './notification.gateway.js';

export interface DispatchNotificationJobItem {
  userId: string;
  relatedEntityId?: string | null;
}

export interface DispatchNotificationJobData {
  tenantId: string;
  type: string;
  title: string;
  body: string;
  recipients: DispatchNotificationJobItem[];
}

export type NotificationView = NotificationPushView;

export interface UnreadCountView {
  unreadCount: number;
}

export interface MarkAllReadResultView {
  updatedCount: number;
  unreadCount: number;
}

@Injectable()
export class NotificationService {
  private readonly logger = new Logger(NotificationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly authService: AuthService,
    private readonly notificationGateway: NotificationGateway,
    @InjectQueue(QUEUE_NAMES.NOTIFICATION)
    private readonly notificationQueue: Queue<DispatchNotificationJobData>,
  ) {}

  // ───────────────────────── N3: Tra cứu Hộp thư & Số lượng Chưa đọc ─────────────────────────

  async listMyNotifications(
    tenantId: string,
    actor: AuthenticatedUser,
    query: FilterNotificationDto,
  ): Promise<PaginatedResult<NotificationView>> {
    const search = query.search?.trim();
    const where: Prisma.NotificationWhereInput = {
      tenantId,
      userId: actor.userId,
      ...(query.unreadOnly ? { readAt: null } : {}),
      ...(query.type ? { type: query.type } : {}),
      ...(search
        ? {
            OR: [
              { title: { contains: search, mode: 'insensitive' } },
              { body: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.notification.count({ where }),
      this.prisma.notification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
    ]);

    return {
      items: rows.map((row) => this.toNotificationView(row)),
      meta: PaginationMetaDto.create(total, query.page, query.limit),
    };
  }

  async getUnreadCount(
    tenantId: string,
    actor: AuthenticatedUser,
  ): Promise<UnreadCountView> {
    const unreadCount = await this.countUnreadForUser(tenantId, actor.userId);
    return { unreadCount };
  }

  // ───────────────────────── N4: Đánh dấu Đã đọc & Đồng bộ Đa tab ─────────────────────────

  async markAsRead(
    tenantId: string,
    actor: AuthenticatedUser,
    notificationId: string,
  ): Promise<NotificationView> {
    const existing = await this.prisma.notification.findFirst({
      where: {
        id: notificationId,
        tenantId,
        userId: actor.userId,
      },
    });

    if (!existing) {
      throw new BusinessException(
        ErrorCode.ERR_NOT_FOUND,
        'Không tìm thấy thông báo trong hộp thư của bạn.',
      );
    }

    const updated =
      existing.readAt === null
        ? await this.prisma.notification.update({
            where: { id: existing.id },
            data: { readAt: nowUtc() },
          })
        : existing;

    const unreadCount = await this.countUnreadForUser(tenantId, actor.userId);
    this.notificationGateway.emitUnreadCount(
      tenantId,
      actor.userId,
      unreadCount,
    );

    return this.toNotificationView(updated);
  }

  async markAllAsRead(
    tenantId: string,
    actor: AuthenticatedUser,
  ): Promise<MarkAllReadResultView> {
    const updated = await this.prisma.notification.updateMany({
      where: {
        tenantId,
        userId: actor.userId,
        readAt: null,
      },
      data: {
        readAt: nowUtc(),
      },
    });

    this.notificationGateway.emitUnreadCount(tenantId, actor.userId, 0);

    return {
      updatedCount: updated.count,
      unreadCount: 0,
    };
  }

  // ───────────────────────── N2 & N5: API Nội bộ Phát Thông báo Bất đồng bộ ─────────────────────────

  /**
   * Gửi thông báo tới danh sách userId cụ thể (tự động lọc trùng và bỏ qua actor thực hiện thao tác).
   * Không bao giờ ném lỗi làm ảnh hưởng giao dịch nghiệp vụ chính (Fault-Isolated).
   */
  async notifyUsers(params: {
    tenantId: string;
    userIds: string[];
    excludeUserId?: string;
    type: string;
    title: string;
    body: string;
    relatedEntityId?: string | null;
  }): Promise<void> {
    const uniqueUserIds = [...new Set(params.userIds)].filter(
      (uid) => uid && uid !== params.excludeUserId,
    );

    if (uniqueUserIds.length === 0) {
      return;
    }

    await this.enqueueDispatch({
      tenantId: params.tenantId,
      type: params.type,
      title: params.title,
      body: params.body,
      recipients: uniqueUserIds.map((userId) => ({
        userId,
        relatedEntityId: params.relatedEntityId ?? null,
      })),
    });
  }

  /**
   * Gửi thông báo tới danh sách nhân sự (tự tra cứu tài khoản User đang active ứng với employeeId).
   */
  async notifyEmployees(params: {
    tenantId: string;
    employeeIds: string[];
    excludeUserId?: string;
    type: string;
    title: string;
    body: string;
    relatedEntityId?: string | null;
  }): Promise<void> {
    try {
      const empToUserMap =
        await this.authService.resolveActiveUserMapByEmployeeIds(
          params.tenantId,
          params.employeeIds,
        );

      await this.notifyUsers({
        tenantId: params.tenantId,
        userIds: [...empToUserMap.values()],
        excludeUserId: params.excludeUserId,
        type: params.type,
        title: params.title,
        body: params.body,
        relatedEntityId: params.relatedEntityId,
      });
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : 'Unknown notification error';
      this.logger.warn(`notifyEmployees skipped due to error: ${msg}`);
    }
  }

  /**
   * Gửi thông báo riêng từng relatedEntityId cho từng nhân sự (dùng khi phát hành phiếu lương hàng loạt,
   * mỗi người nhận đúng ID phiếu lương của riêng mình mà không lộ số tiền).
   */
  async notifyEmployeesWithIndividualEntities(params: {
    tenantId: string;
    items: Array<{ employeeId: string; relatedEntityId: string }>;
    excludeUserId?: string;
    type: string;
    title: string;
    body: string;
  }): Promise<void> {
    try {
      if (params.items.length === 0) {
        return;
      }

      const empToUserMap =
        await this.authService.resolveActiveUserMapByEmployeeIds(
          params.tenantId,
          params.items.map((i) => i.employeeId),
        );

      const recipients: DispatchNotificationJobItem[] = [];
      const seenUsers = new Set<string>();

      for (const item of params.items) {
        const userId = empToUserMap.get(item.employeeId);
        if (
          !userId ||
          userId === params.excludeUserId ||
          seenUsers.has(userId)
        ) {
          continue;
        }
        seenUsers.add(userId);
        recipients.push({
          userId,
          relatedEntityId: item.relatedEntityId,
        });
      }

      if (recipients.length === 0) {
        return;
      }

      await this.enqueueDispatch({
        tenantId: params.tenantId,
        type: params.type,
        title: params.title,
        body: params.body,
        recipients,
      });
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : 'Unknown notification error';
      this.logger.warn(
        `notifyEmployeesWithIndividualEntities skipped due to error: ${msg}`,
      );
    }
  }

  /**
   * Gửi thông báo tới các tài khoản giữ vai trò quản trị tại Chi nhánh (ví dụ Manager, Owner).
   */
  async notifyBranchRoles(params: {
    tenantId: string;
    branchId?: string | null;
    roles: BranchRole[];
    excludeUserId?: string;
    type: string;
    title: string;
    body: string;
    relatedEntityId?: string | null;
  }): Promise<void> {
    try {
      const userIds =
        await this.authService.resolveActiveUserIdsByBranchRoles({
          tenantId: params.tenantId,
          branchId: params.branchId,
          roles: params.roles,
        });

      await this.notifyUsers({
        tenantId: params.tenantId,
        userIds,
        excludeUserId: params.excludeUserId,
        type: params.type,
        title: params.title,
        body: params.body,
        relatedEntityId: params.relatedEntityId,
      });
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : 'Unknown notification error';
      this.logger.warn(`notifyBranchRoles skipped due to error: ${msg}`);
    }
  }

  /**
   * Được gọi bởi NotificationProcessor (BullMQ Worker) để lưu DB và bắn WebSocket.
   */
  async processDispatchJob(data: DispatchNotificationJobData): Promise<number> {
    let delivered = 0;

    for (const recipient of data.recipients) {
      const created = await this.prisma.notification.create({
        data: {
          tenantId: data.tenantId,
          userId: recipient.userId,
          type: data.type.slice(0, 50),
          title: data.title.slice(0, 255),
          body: data.body.slice(0, 1000),
          relatedEntityId: recipient.relatedEntityId ?? null,
        },
      });

      const unreadCount = await this.countUnreadForUser(
        data.tenantId,
        recipient.userId,
      );

      this.notificationGateway.emitNewNotification(
        data.tenantId,
        recipient.userId,
        {
          notification: this.toNotificationView(created),
          unreadCount,
        },
      );

      delivered += 1;
    }

    return delivered;
  }

  // ───────────────────────── Private Helpers ─────────────────────────

  private async enqueueDispatch(
    payload: DispatchNotificationJobData,
  ): Promise<void> {
    if (payload.recipients.length === 0) {
      return;
    }

    try {
      await this.notificationQueue.add(
        JOB_NAMES.DISPATCH_NOTIFICATION,
        payload,
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown queue error';
      this.logger.warn(
        `BullMQ notification enqueue failed (${msg}), falling back to inline dispatch.`,
      );
      try {
        await this.processDispatchJob(payload);
      } catch (fallbackErr) {
        const fbMsg =
          fallbackErr instanceof Error
            ? fallbackErr.message
            : 'Unknown inline notification error';
        this.logger.warn(`Inline notification fallback failed: ${fbMsg}`);
      }
    }
  }

  private async countUnreadForUser(
    tenantId: string,
    userId: string,
  ): Promise<number> {
    return this.prisma.notification.count({
      where: {
        tenantId,
        userId,
        readAt: null,
      },
    });
  }

  private toNotificationView(row: Notification): NotificationView {
    return {
      id: row.id,
      tenantId: row.tenantId,
      userId: row.userId,
      type: row.type,
      title: row.title,
      body: row.body,
      relatedEntityId: row.relatedEntityId,
      readAt: row.readAt,
      createdAt: row.createdAt,
    };
  }
}

/**
 * BullMQ Worker chạy ngầm lưu thông báo vào PostgreSQL và phát sự kiện Socket.IO thời gian thực.
 */
@Processor(QUEUE_NAMES.NOTIFICATION, {
  drainDelay: 5,
  stalledInterval: 60_000,
})
export class NotificationProcessor extends WorkerHost {
  private readonly logger = new Logger(NotificationProcessor.name);

  constructor(private readonly notificationService: NotificationService) {
    super();
  }

  async process(job: Job<DispatchNotificationJobData>): Promise<number> {
    if (job.name !== JOB_NAMES.DISPATCH_NOTIFICATION) {
      this.logger.warn(
        `Bỏ qua job không xác định trên queue notification: ${job.name}`,
      );
      return 0;
    }

    return this.notificationService.processDispatchJob(job.data);
  }
}
