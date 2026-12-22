import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BranchRole } from '@prisma/client';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator.js';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { PaginatedResult } from '../../common/dto/api-response.dto.js';
import {
  CreateLeaveRequestDto,
  FilterLeaveBalanceDto,
  FilterLeaveRequestDto,
  UpsertLeaveBalanceDto,
} from './dto/create-leave-request.dto.js';
import {
  CancelLeaveRequestDto,
  ReviewLeaveDto,
} from './dto/review-leave.dto.js';
import {
  LeaveService,
  type LeaveBalanceView,
  type LeaveRequestDetailView,
  type LeaveRequestView,
} from './leave.service.js';

@ApiTags('Leave - Nghỉ phép & Quỹ phép năm')
@ApiBearerAuth()
@Controller('leave')
export class LeaveController {
  constructor(private readonly leaveService: LeaveService) {}

  @Get('balances')
  @ApiOperation({
    summary:
      'Xem quỹ phép năm (nhân viên xem của bản thân; Quản trị/Kế toán xem theo chi nhánh)',
  })
  listBalances(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: FilterLeaveBalanceDto,
  ): Promise<PaginatedResult<LeaveBalanceView>> {
    return this.leaveService.listLeaveBalances(tenantId, user, query);
  }

  @Put('balances/:employeeId/:year')
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({
    summary:
      'Thiết lập tổng số ngày phép năm được cấp cho nhân sự (chỉ Owner / Manager)',
  })
  upsertBalance(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @Param('year', ParseIntPipe) year: number,
    @Body() dto: UpsertLeaveBalanceDto,
  ): Promise<LeaveBalanceView> {
    return this.leaveService.upsertLeaveBalance(
      tenantId,
      user,
      employeeId,
      year,
      dto,
    );
  }

  @Post('requests')
  @ApiOperation({
    summary:
      'Nộp đơn nghỉ phép (tự động giữ chỗ pendingDays và kiểm tra ca trùng)',
  })
  createRequest(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateLeaveRequestDto,
  ): Promise<LeaveRequestDetailView> {
    return this.leaveService.createLeaveRequest(tenantId, user, dto);
  }

  @Get('requests')
  @ApiOperation({
    summary: 'Danh sách đơn nghỉ phép (phân trang, lọc theo trạng thái / loại / ngày)',
  })
  listRequests(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: FilterLeaveRequestDto,
  ): Promise<PaginatedResult<LeaveRequestView>> {
    return this.leaveService.listLeaveRequests(tenantId, user, query);
  }

  @Get('requests/:id')
  @ApiOperation({
    summary: 'Chi tiết đơn nghỉ phép kèm danh sách các ca làm việc bị trùng',
  })
  getRequestDetail(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<LeaveRequestDetailView> {
    return this.leaveService.getLeaveRequestDetail(tenantId, user, id);
  }

  @Patch('requests/:id/review')
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({
    summary:
      'Quản lý duyệt hoặc từ chối đơn nghỉ phép (đồng bộ bảng công & hủy ca trùng tùy chọn)',
  })
  reviewRequest(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewLeaveDto,
  ): Promise<LeaveRequestDetailView> {
    return this.leaveService.reviewLeaveRequest(tenantId, user, id, dto);
  }

  @Patch('requests/:id/cancel')
  @ApiOperation({
    summary:
      'Nhân viên tự rút đơn đang chờ duyệt / Quản lý thu hồi đơn đã duyệt trước ngày nghỉ',
  })
  cancelRequest(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelLeaveRequestDto,
  ): Promise<LeaveRequestDetailView> {
    return this.leaveService.cancelLeaveRequest(tenantId, user, id, dto);
  }
}
