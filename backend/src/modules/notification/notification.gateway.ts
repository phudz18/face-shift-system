import { Logger } from '@nestjs/common';
import {
  OnGatewayConnection,
  OnGatewayDisconnect,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { ErrorCode } from '../../common/constants/error-codes.constant.js';
import { PrismaService } from '../../core/database/prisma.service.js';
import { AuthService } from '../auth/auth.service.js';

export interface NotificationPushView {
  id: string;
  tenantId: string;
  userId: string;
  type: string;
  title: string;
  body: string;
  relatedEntityId: string | null;
  readAt: Date | null;
  createdAt: Date;
}

interface SocketUserData {
  userId: string;
  tenantId: string;
}

@WebSocketGateway({
  namespace: '/notifications',
  cors: {
    origin: true,
    credentials: true,
  },
})
export class NotificationGateway
  implements OnGatewayConnection, OnGatewayDisconnect
{
  private readonly logger = new Logger(NotificationGateway.name);

  @WebSocketServer()
  private server?: Server;

  constructor(
    private readonly authService: AuthService,
    private readonly prisma: PrismaService,
  ) {}

  async handleConnection(client: Socket): Promise<void> {
    try {
      const rawToken = this.extractHandshakeToken(client);
      if (!rawToken) {
        this.rejectAndDisconnect(
          client,
          'Thiếu Access Token xác thực kênh thông báo thời gian thực.',
        );
        return;
      }

      const user = await this.authService.verifyAccessTokenForSocket(rawToken);
      const userData: SocketUserData = {
        userId: user.userId,
        tenantId: user.tenantId,
      };
      client.data = { ...(client.data as Record<string, unknown>), ...userData };

      const personalRoom = this.buildUserRoom(user.tenantId, user.userId);
      await client.join(personalRoom);

      const unreadCount = await this.prisma.notification.count({
        where: {
          tenantId: user.tenantId,
          userId: user.userId,
          readAt: null,
        },
      });

      client.emit('notification:connected', {
        userId: user.userId,
        unreadCount,
      });
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Xác thực kết nối WebSocket thất bại.';
      this.rejectAndDisconnect(client, message);
    }
  }

  handleDisconnect(client: Socket): void {
    const data = client.data as Partial<SocketUserData> | undefined;
    if (data?.userId) {
      this.logger.debug(
        `Socket disconnected: id=${client.id} userId=${data.userId}`,
      );
    }
  }

  emitNewNotification(
    tenantId: string,
    userId: string,
    payload: {
      notification: NotificationPushView;
      unreadCount: number;
    },
  ): void {
    if (!this.server) {
      return;
    }
    const room = this.buildUserRoom(tenantId, userId);
    this.server.to(room).emit('notification:new', payload);
  }

  emitUnreadCount(
    tenantId: string,
    userId: string,
    unreadCount: number,
  ): void {
    if (!this.server) {
      return;
    }
    const room = this.buildUserRoom(tenantId, userId);
    this.server.to(room).emit('notification:unread_count', { unreadCount });
  }

  private buildUserRoom(tenantId: string, userId: string): string {
    return `user:${tenantId}:${userId}`;
  }

  private extractHandshakeToken(client: Socket): string | null {
    const authObj = client.handshake.auth as
      | Record<string, unknown>
      | undefined;
    if (authObj && typeof authObj.token === 'string' && authObj.token.trim()) {
      return authObj.token.trim();
    }

    const authHeader = client.handshake.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.trim()) {
      return authHeader.trim();
    }

    return null;
  }

  private rejectAndDisconnect(client: Socket, message: string): void {
    client.emit('notification:error', {
      errorCode: ErrorCode.ERR_UNAUTHORIZED,
      message,
    });
    client.disconnect(true);
  }
}
