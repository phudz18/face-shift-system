import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { KIOSK_KEY_HEADER } from '../../common/constants/system.constant.js';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator.js';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/current-user.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import type { PaginatedResult } from '../../common/dto/api-response.dto.js';
import {
  AttendanceService,
  type AttendanceCheckinResultView,
  type AttendanceEventView,
  type EvidenceUploadUrlView,
  type IssuedFallbackCodeView,
  type SyncOfflineBatchResultView,
} from './attendance.service.js';
import {
  FallbackCheckinDto,
  FilterAttendanceEventDto,
  IssueFallbackCodeDto,
  RequestEvidenceUploadUrlDto,
  VerifyFaceAttendanceDto,
} from './dto/checkin-event.dto.js';
import { SyncOfflineBatchDto } from './dto/sync-offline-batch.dto.js';

@ApiTags('Attendance - Ghi nhận Chấm công & Đồng bộ Kiosk')
@Controller('attendance')
export class AttendanceController {
  constructor(private readonly attendanceService: AttendanceService) {}

  @Public()
  @Post('verify-face')
  @ApiHeader({
    name: 'X-Kiosk-Key',
    required: true,
    description: 'Khóa bí mật của thiết bị Kiosk đặt tại chi nhánh',
  })
  @ApiOperation({
    summary:
      'Quẹt mặt chấm công trực tuyến tại Kiosk (pgvector + Geofencing + Cooldown 60s)',
  })
  verifyFace(
    @Body() dto: VerifyFaceAttendanceDto,
    @Headers(KIOSK_KEY_HEADER) kioskApiKey?: string,
  ): Promise<AttendanceCheckinResultView> {
    return this.attendanceService.verifyFaceAndRecord(dto, kioskApiKey);
  }

  @Public()
  @Post('evidence-upload-url')
  @ApiHeader({
    name: 'X-Kiosk-Key',
    required: true,
    description: 'Khóa bí mật của thiết bị Kiosk đặt tại chi nhánh',
  })
  @ApiOperation({
    summary:
      'Cấp Presigned Upload URL (hạn 5 phút) để Kiosk tải ảnh minh chứng chấm công trực tiếp lên Cloudflare R2',
  })
  createEvidenceUploadUrl(
    @Body() dto: RequestEvidenceUploadUrlDto,
    @Headers(KIOSK_KEY_HEADER) kioskApiKey?: string,
  ): Promise<EvidenceUploadUrlView> {
    return this.attendanceService.createEvidenceUploadUrl(dto, kioskApiKey);
  }

  @ApiBearerAuth()
  @Post('fallback-codes')
  @ApiOperation({
    summary:
      'Cấp mã PIN / QR dự phòng dùng 1 lần (hạn 5 phút) khi Kiosk không nhận diện được khuôn mặt',
  })
  issueFallbackCode(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: IssueFallbackCodeDto,
  ): Promise<IssuedFallbackCodeView> {
    return this.attendanceService.issueFallbackCode(tenantId, user, dto);
  }

  @Public()
  @Post('fallback-code')
  @ApiHeader({
    name: 'X-Kiosk-Key',
    required: true,
    description: 'Khóa bí mật của thiết bị Kiosk đặt tại chi nhánh',
  })
  @ApiOperation({
    summary:
      'Chấm công bằng mã PIN / QR dự phòng tại Kiosk (có chống Brute-force khóa 5 phút)',
  })
  checkinWithFallbackCode(
    @Body() dto: FallbackCheckinDto,
    @Headers(KIOSK_KEY_HEADER) kioskApiKey?: string,
  ): Promise<AttendanceCheckinResultView> {
    return this.attendanceService.checkinWithFallbackCode(dto, kioskApiKey);
  }

  @Public()
  @Post('sync-offline-batch')
  @HttpCode(HttpStatus.OK)
  @ApiHeader({
    name: 'X-Kiosk-Key',
    required: true,
    description: 'Khóa bí mật của thiết bị Kiosk đặt tại chi nhánh',
  })
  @ApiOperation({
    summary:
      'Đồng bộ theo lô các sự kiện chấm công ngoại tuyến khi Kiosk có mạng trở lại',
  })
  syncOfflineBatch(
    @Body() dto: SyncOfflineBatchDto,
    @Headers(KIOSK_KEY_HEADER) kioskApiKey?: string,
  ): Promise<SyncOfflineBatchResultView> {
    return this.attendanceService.syncOfflineBatch(dto, kioskApiKey);
  }

  @ApiBearerAuth()
  @Get('events')
  @ApiOperation({
    summary: 'Tra cứu nhật ký sự kiện chấm công gốc (Append-Only Event Stream)',
  })
  listEvents(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: FilterAttendanceEventDto,
  ): Promise<PaginatedResult<AttendanceEventView>> {
    return this.attendanceService.listAttendanceEvents(tenantId, user, query);
  }
}
