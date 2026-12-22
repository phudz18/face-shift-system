import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BranchRole } from '@prisma/client';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import {
  CreateHolidayDto,
  FilterHolidayDto,
  UpdateHolidayDto,
} from './dto/holiday.dto.js';
import { UpdateSettingsDto } from './dto/update-settings.dto.js';
import {
  TenantService,
  type HolidayView,
  type TenantOverview,
} from './tenant.service.js';

@ApiTags('Tenant - Công ty, Cấu hình & Lịch Nghỉ lễ')
@ApiBearerAuth()
@Controller('tenants')
export class TenantController {
  constructor(private readonly tenantService: TenantService) {}

  @Get('settings')
  @ApiOperation({ summary: 'Xem thông tin công ty và cấu hình AI / chấm công' })
  getSettings(@CurrentTenant() tenantId: string): Promise<TenantOverview> {
    return this.tenantService.getSettings(tenantId);
  }

  @Patch('settings')
  @Roles(BranchRole.owner)
  @ApiOperation({ summary: 'Cập nhật cấu hình AI / chấm công (chỉ owner)' })
  updateSettings(
    @CurrentTenant() tenantId: string,
    @Body() dto: UpdateSettingsDto,
  ): Promise<TenantOverview> {
    return this.tenantService.updateSettings(tenantId, dto);
  }

  @Get('holidays')
  @ApiOperation({
    summary:
      'Danh sách lịch nghỉ lễ của doanh nghiệp / chi nhánh (lọc theo năm và chi nhánh)',
  })
  listHolidays(
    @CurrentTenant() tenantId: string,
    @Query() query: FilterHolidayDto,
  ): Promise<HolidayView[]> {
    return this.tenantService.listHolidays(tenantId, query);
  }

  @Post('holidays')
  @Roles(BranchRole.owner)
  @ApiOperation({
    summary:
      'Thiết lập ngày nghỉ lễ mới & hệ số nhân lương ngày lễ (chỉ owner)',
  })
  createHoliday(
    @CurrentTenant() tenantId: string,
    @Body() dto: CreateHolidayDto,
  ): Promise<HolidayView> {
    return this.tenantService.createHoliday(tenantId, dto);
  }

  @Patch('holidays/:holidayId')
  @Roles(BranchRole.owner)
  @ApiOperation({
    summary: 'Cập nhật thông tin ngày nghỉ lễ & hệ số lương (chỉ owner)',
  })
  updateHoliday(
    @CurrentTenant() tenantId: string,
    @Param('holidayId', ParseUUIDPipe) holidayId: string,
    @Body() dto: UpdateHolidayDto,
  ): Promise<HolidayView> {
    return this.tenantService.updateHoliday(tenantId, holidayId, dto);
  }

  @Delete('holidays/:holidayId')
  @Roles(BranchRole.owner)
  @ApiOperation({ summary: 'Xóa ngày nghỉ lễ của doanh nghiệp (chỉ owner)' })
  deleteHoliday(
    @CurrentTenant() tenantId: string,
    @Param('holidayId', ParseUUIDPipe) holidayId: string,
  ): Promise<null> {
    return this.tenantService.deleteHoliday(tenantId, holidayId);
  }
}
