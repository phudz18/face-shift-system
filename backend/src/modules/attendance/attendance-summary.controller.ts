import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BranchRole, type AttendancePeriodLock } from '@prisma/client';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator.js';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { PaginatedResult } from '../../common/dto/api-response.dto.js';
import {
  AttendanceSummaryService,
  type DailyAttendanceSummaryDetailView,
  type DailyAttendanceSummaryView,
} from './attendance-summary.service.js';
import {
  AdjustAttendanceDto,
  FilterDailySummaryDto,
} from './dto/adjust-attendance.dto.js';
import {
  FilterPeriodLockDto,
  LockPeriodDto,
} from './dto/lock-period.dto.js';

@ApiTags('Attendance Summary - Bảng tổng hợp công, Điều chỉnh & Khóa sổ')
@ApiBearerAuth()
@Controller('attendance')
export class AttendanceSummaryController {
  constructor(
    private readonly attendanceSummaryService: AttendanceSummaryService,
  ) {}

  @Get('daily-summaries')
  @ApiOperation({
    summary:
      'Tra cứu bảng tổng hợp công theo ngày (phân quyền theo chi nhánh / cá nhân)',
  })
  listDailySummaries(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: FilterDailySummaryDto,
  ): Promise<PaginatedResult<DailyAttendanceSummaryView>> {
    return this.attendanceSummaryService.listDailySummaries(
      tenantId,
      user,
      query,
    );
  }

  @Get('daily-summaries/:summaryId')
  @ApiOperation({
    summary:
      'Xem chi tiết 1 dòng tổng hợp công kèm timeline sự kiện gốc và lịch sử điều chỉnh',
  })
  getDailySummaryDetail(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('summaryId', ParseUUIDPipe) summaryId: string,
  ): Promise<DailyAttendanceSummaryDetailView> {
    return this.attendanceSummaryService.getDailySummaryDetail(
      tenantId,
      user,
      summaryId,
    );
  }

  @Post('adjustments')
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({
    summary:
      'Quản lý điều chỉnh / bổ sung công (lưu before/after snapshot, giữ bất biến sự kiện gốc)',
  })
  adjustAttendance(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: AdjustAttendanceDto,
  ): Promise<DailyAttendanceSummaryDetailView> {
    return this.attendanceSummaryService.adjustAttendance(tenantId, user, dto);
  }

  @Get('period-locks')
  @Roles(BranchRole.owner, BranchRole.manager, BranchRole.accountant)
  @ApiOperation({
    summary: 'Danh sách các kỳ công (YYYY-MM) đã khóa sổ theo chi nhánh',
  })
  listPeriodLocks(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: FilterPeriodLockDto,
  ): Promise<PaginatedResult<AttendancePeriodLock>> {
    return this.attendanceSummaryService.listPeriodLocks(tenantId, user, query);
  }

  @Post('period-locks')
  @Roles(BranchRole.owner, BranchRole.manager, BranchRole.accountant)
  @ApiOperation({
    summary: 'Khóa sổ kỳ công YYYY-MM của chi nhánh để đóng băng dữ liệu công',
  })
  lockPeriod(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: LockPeriodDto,
  ): Promise<AttendancePeriodLock> {
    return this.attendanceSummaryService.lockPeriod(tenantId, user, dto);
  }

  @Delete('period-locks/:lockId')
  @Roles(BranchRole.owner)
  @ApiOperation({
    summary:
      'Mở khóa kỳ công khẩn cấp (chỉ Owner, tự động chặn nếu Bảng lương đã chốt cứng)',
  })
  unlockPeriod(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('lockId', ParseUUIDPipe) lockId: string,
  ): Promise<null> {
    return this.attendanceSummaryService.unlockPeriod(tenantId, user, lockId);
  }
}
