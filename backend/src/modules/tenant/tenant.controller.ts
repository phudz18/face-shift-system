import { Body, Controller, Get, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BranchRole } from '@prisma/client';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { UpdateSettingsDto } from './dto/update-settings.dto.js';
import { TenantService, type TenantOverview } from './tenant.service.js';

@ApiTags('Tenant - Công ty & Cấu hình')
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
}
