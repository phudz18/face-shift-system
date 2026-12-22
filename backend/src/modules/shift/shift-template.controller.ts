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
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { PaginatedResult } from '../../common/dto/api-response.dto.js';
import {
  CreateShiftTemplateDto,
  FilterShiftTemplateDto,
  UpdateShiftTemplateDto,
} from './dto/create-shift-template.dto.js';
import { ShiftService, type ShiftTemplateView } from './shift.service.js';

@ApiTags('Shift - Khung ca mẫu (Templates)')
@ApiBearerAuth()
@Controller('shifts/templates')
export class ShiftTemplateController {
  constructor(private readonly shiftService: ShiftService) {}

  @Get()
  @ApiOperation({ summary: 'Danh sách các khung ca mẫu theo chi nhánh' })
  list(
    @CurrentTenant() tenantId: string,
    @Query() query: FilterShiftTemplateDto,
  ): Promise<PaginatedResult<ShiftTemplateView>> {
    return this.shiftService.listShiftTemplates(tenantId, query);
  }

  @Post()
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({
    summary: 'Tạo khung ca mẫu mới (hỗ trợ ca chuẩn, ca gãy, ca qua đêm isOvernight)',
  })
  create(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateShiftTemplateDto,
  ): Promise<ShiftTemplateView> {
    return this.shiftService.createShiftTemplate(tenantId, user, dto);
  }

  @Patch(':templateId')
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({ summary: 'Cập nhật cấu hình khung ca mẫu' })
  update(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('templateId', ParseUUIDPipe) templateId: string,
    @Body() dto: UpdateShiftTemplateDto,
  ): Promise<ShiftTemplateView> {
    return this.shiftService.updateShiftTemplate(
      tenantId,
      user,
      templateId,
      dto,
    );
  }

  @Delete(':templateId')
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({ summary: 'Xóa mềm khung ca mẫu' })
  remove(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('templateId', ParseUUIDPipe) templateId: string,
  ): Promise<null> {
    return this.shiftService.deleteShiftTemplate(tenantId, user, templateId);
  }
}
