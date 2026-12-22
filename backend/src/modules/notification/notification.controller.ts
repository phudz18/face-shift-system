import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator.js';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/current-user.decorator.js';
import type { PaginatedResult } from '../../common/dto/api-response.dto.js';
import { FilterNotificationDto } from './dto/filter-notification.dto.js';
import {
  NotificationService,
  type MarkAllReadResultView,
  type NotificationView,
  type UnreadCountView,
} from './notification.service.js';

@ApiTags('Notification - Hộp thư Thông báo & Kênh Thời gian thực')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationController {
  constructor(private readonly notificationService: NotificationService) {}

  @Get()
  @ApiOperation({
    summary:
      'Danh sách hộp thư thông báo cá nhân của người dùng hiện tại (phân trang, lọc chưa đọc)',
  })
  listMyNotifications(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: FilterNotificationDto,
  ): Promise<PaginatedResult<NotificationView>> {
    return this.notificationService.listMyNotifications(tenantId, user, query);
  }

  @Get('unread-count')
  @ApiOperation({
    summary: 'Đếm nhanh số lượng thông báo chưa đọc trên biểu tượng quả chuông',
  })
  getUnreadCount(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<UnreadCountView> {
    return this.notificationService.getUnreadCount(tenantId, user);
  }

  @Patch('read-all')
  @ApiOperation({
    summary:
      'Đánh dấu toàn bộ thông báo chưa đọc là đã đọc và đồng bộ sang các tab khác',
  })
  markAllAsRead(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<MarkAllReadResultView> {
    return this.notificationService.markAllAsRead(tenantId, user);
  }

  @Patch(':notificationId/read')
  @ApiOperation({
    summary: 'Đánh dấu 1 thông báo cụ thể là đã đọc',
  })
  markAsRead(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('notificationId', ParseUUIDPipe) notificationId: string,
  ): Promise<NotificationView> {
    return this.notificationService.markAsRead(
      tenantId,
      user,
      notificationId,
    );
  }
}
