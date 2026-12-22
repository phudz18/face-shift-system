import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { BranchRole } from '@prisma/client';
import type { Request } from 'express';
import {
  KIOSK_ID_HEADER,
  KIOSK_KEY_HEADER,
} from '../../common/constants/system.constant.js';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator.js';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/current-user.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { PaginatedResult } from '../../common/dto/api-response.dto.js';
import {
  BiometricService,
  type KioskHeartbeatResult,
  type KioskView,
  type PairedKioskResult,
  type PairingTokenView,
} from './biometric.service.js';
import {
  CreatePairingTokenDto,
  FilterKioskDto,
  PairKioskDto,
  UpdateKioskStatusDto,
} from './dto/pair-kiosk.dto.js';

@ApiTags('Kiosk - Thiết bị Chấm công Kiosk')
@Controller('kiosks')
export class KioskController {
  constructor(private readonly biometricService: BiometricService) {}

  @ApiBearerAuth()
  @Post('pairing-tokens')
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({
    summary: 'Sinh mã ghép đôi 6 chữ số (hạn 10 phút) để kết nối Kiosk mới',
  })
  createPairingToken(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreatePairingTokenDto,
  ): Promise<PairingTokenView> {
    return this.biometricService.createPairingToken(tenantId, user, dto);
  }

  @Public()
  @Post('pair')
  @ApiOperation({
    summary: 'Ghép đôi thiết bị Kiosk bằng mã 6 chữ số và nhận Kiosk API Key',
  })
  pair(
    @Body() dto: PairKioskDto,
    @Req() req: Request,
  ): Promise<PairedKioskResult> {
    const forwardedFor = req.headers['x-forwarded-for'];
    const ipAddress =
      typeof forwardedFor === 'string'
        ? forwardedFor.split(',')[0]?.trim()
        : req.ip;
    return this.biometricService.pairKiosk(dto, ipAddress || 'unknown');
  }

  @Public()
  @Post('heartbeat')
  @HttpCode(HttpStatus.OK)
  @ApiHeader({
    name: 'X-Kiosk-Id',
    required: true,
    description: 'UUID của thiết bị Kiosk',
  })
  @ApiHeader({
    name: 'X-Kiosk-Key',
    required: true,
    description: 'Khóa bí mật của thiết bị Kiosk',
  })
  @ApiOperation({
    summary: 'Kiosk gửi tín hiệu sống (Heartbeat) và đồng bộ ngưỡng nhận diện',
  })
  heartbeat(
    @Headers(KIOSK_ID_HEADER) kioskId?: string,
    @Headers(KIOSK_KEY_HEADER) kioskApiKey?: string,
  ): Promise<KioskHeartbeatResult> {
    return this.biometricService.heartbeatKiosk(kioskId, kioskApiKey);
  }

  @ApiBearerAuth()
  @Get()
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({ summary: 'Danh sách thiết bị Kiosk theo chi nhánh' })
  list(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: FilterKioskDto,
  ): Promise<PaginatedResult<KioskView>> {
    return this.biometricService.listKiosks(tenantId, user, query);
  }

  @ApiBearerAuth()
  @Patch(':kioskId/status')
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({ summary: 'Kích hoạt hoặc tạm khóa thiết bị Kiosk từ xa' })
  updateStatus(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('kioskId', ParseUUIDPipe) kioskId: string,
    @Body() dto: UpdateKioskStatusDto,
  ): Promise<KioskView> {
    return this.biometricService.updateKioskStatus(
      tenantId,
      user,
      kioskId,
      dto,
    );
  }

  @ApiBearerAuth()
  @Delete(':kioskId')
  @Roles(BranchRole.owner)
  @ApiOperation({ summary: 'Gỡ bỏ (xóa mềm) thiết bị Kiosk (chỉ owner)' })
  remove(
    @CurrentTenant() tenantId: string,
    @Param('kioskId', ParseUUIDPipe) kioskId: string,
  ): Promise<null> {
    return this.biometricService.deleteKiosk(tenantId, kioskId);
  }
}
