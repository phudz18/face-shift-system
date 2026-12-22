import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BranchRole, type BranchSupportRequest } from '@prisma/client';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator.js';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { PaginatedResult } from '../../common/dto/api-response.dto.js';
import {
  CreateSupportRequestDto,
  FilterSupportRequestDto,
  ResolveSupportRequestDto,
} from './dto/create-support-request.dto.js';
import { ShiftService } from './shift.service.js';

@ApiTags('Shift - Mượn nhân sự liên chi nhánh (Branch Support)')
@ApiBearerAuth()
@Controller('shifts/branch-supports')
export class BranchSupportController {
  constructor(private readonly shiftService: ShiftService) {}

  @Get()
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({ summary: 'Danh sách phiếu yêu cầu hỗ trợ nhân sự liên chi nhánh' })
  list(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: FilterSupportRequestDto,
  ): Promise<PaginatedResult<BranchSupportRequest>> {
    return this.shiftService.listSupportRequests(tenantId, user, query);
  }

  @Post()
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({
    summary: 'Chi nhánh thiếu người gửi phiếu đề nghị mượn nhân sự sang chi nhánh bạn',
  })
  create(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateSupportRequestDto,
  ): Promise<BranchSupportRequest> {
    return this.shiftService.createSupportRequest(tenantId, user, dto);
  }

  @Patch(':id/resolve')
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({
    summary: 'Chi nhánh bạn duyệt cử nhân sự sang hỗ trợ (tạo ca liên chi nhánh)',
  })
  resolve(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ResolveSupportRequestDto,
  ): Promise<BranchSupportRequest> {
    return this.shiftService.resolveSupportRequest(tenantId, user, id, dto);
  }
}
