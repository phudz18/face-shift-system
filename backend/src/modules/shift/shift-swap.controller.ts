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
import { BranchRole, type ShiftSwapRequest } from '@prisma/client';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator.js';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { PaginatedResult } from '../../common/dto/api-response.dto.js';
import {
  CreateSwapRequestDto,
  FilterSwapRequestDto,
  PeerRespondSwapDto,
  ReviewSwapRequestDto,
} from './dto/create-swap-request.dto.js';
import { ShiftService } from './shift.service.js';

@ApiTags('Shift - Đổi ca & Nhường ca (Swap Requests)')
@ApiBearerAuth()
@Controller('shifts/swap-requests')
export class ShiftSwapController {
  constructor(private readonly shiftService: ShiftService) {}

  @Get()
  @ApiOperation({ summary: 'Danh sách các yêu cầu đổi ca / nhường ca' })
  list(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: FilterSwapRequestDto,
  ): Promise<PaginatedResult<ShiftSwapRequest>> {
    return this.shiftService.listSwapRequests(tenantId, user, query);
  }

  @Post()
  @ApiOperation({
    summary: 'Bước 1: Nhân viên tạo yêu cầu đổi ca (2 chiều) hoặc nhờ làm thay (1 chiều)',
  })
  create(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateSwapRequestDto,
  ): Promise<ShiftSwapRequest> {
    return this.shiftService.createSwapRequest(tenantId, user, dto);
  }

  @Patch(':id/peer-respond')
  @ApiOperation({
    summary: 'Bước 2: Đồng nghiệp bấm Đồng ý (peer_approved) hoặc Từ chối',
  })
  peerRespond(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PeerRespondSwapDto,
  ): Promise<ShiftSwapRequest> {
    return this.shiftService.peerRespondSwap(tenantId, user, id, dto);
  }

  @Patch(':id/approve')
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({
    summary: 'Bước 3: Quản lý duyệt cuối và thực thi hoán đổi nguyên tử',
  })
  review(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewSwapRequestDto,
  ): Promise<ShiftSwapRequest> {
    return this.shiftService.reviewSwapRequest(tenantId, user, id, dto);
  }

  @Patch(':id/cancel')
  @ApiOperation({ summary: 'Người gửi tự hủy yêu cầu đổi ca khi chưa chốt' })
  cancel(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ShiftSwapRequest> {
    return this.shiftService.cancelSwapRequest(tenantId, user, id);
  }
}
