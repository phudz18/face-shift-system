import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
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
import {
  AutoScheduleDto,
  CreateManualShiftDto,
  FilterShiftCalendarDto,
  PublishShiftsDto,
} from './dto/auto-schedule.dto.js';
import {
  ShiftService,
  type AutoScheduleResult,
  type ShiftCalendarItemView,
} from './shift.service.js';

@ApiTags('Shift - Lịch phân ca & Xếp ca tự động (Schedule)')
@ApiBearerAuth()
@Controller('shifts')
export class ShiftScheduleController {
  constructor(private readonly shiftService: ShiftService) {}

  @Get('calendar')
  @ApiOperation({
    summary: 'Lấy ma trận ca làm việc theo tuần/tháng (staff chỉ thấy ca đã công bố)',
  })
  getCalendar(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: FilterShiftCalendarDto,
  ): Promise<ShiftCalendarItemView[]> {
    return this.shiftService.getShiftCalendar(tenantId, user, query);
  }

  @Post()
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({
    summary: 'Xếp ca thủ công (kiểm tra trùng ca, nghỉ 8h, maxEmployees + Advisory Lock)',
  })
  createManual(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateManualShiftDto,
  ): Promise<ShiftCalendarItemView> {
    return this.shiftService.createManualShift(tenantId, user, dto);
  }

  @Post('auto-generate')
  @HttpCode(HttpStatus.OK)
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({
    summary: 'Thuật toán xếp ca tự động công bằng (hỗ trợ dryRun xem trước)',
  })
  autoGenerate(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: AutoScheduleDto,
  ): Promise<AutoScheduleResult> {
    return this.shiftService.autoGenerateSchedule(tenantId, user, dto);
  }

  @Patch('publish')
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({
    summary: 'Công bố hàng loạt các ca nháp (draft -> published) trong khoảng ngày',
  })
  publish(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: PublishShiftsDto,
  ): Promise<{ publishedCount: number }> {
    return this.shiftService.publishShifts(tenantId, user, dto);
  }

  @Patch(':shiftId/confirm')
  @ApiOperation({ summary: 'Nhân viên bấm xác nhận ca làm việc được giao' })
  confirm(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('shiftId', ParseUUIDPipe) shiftId: string,
  ): Promise<ShiftCalendarItemView> {
    return this.shiftService.confirmShift(tenantId, user, shiftId);
  }

  @Patch(':shiftId/cancel')
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({ summary: 'Hủy ca làm việc (chuyển trạng thái sang cancelled)' })
  cancel(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('shiftId', ParseUUIDPipe) shiftId: string,
  ): Promise<ShiftCalendarItemView> {
    return this.shiftService.cancelShift(tenantId, user, shiftId);
  }
}
