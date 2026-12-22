import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AttendanceEventType, AttendanceMethod } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { PaginationDto } from '../../../common/dto/pagination.dto.js';
import {
  GeoLocationDto,
  VerifyFaceDto,
} from '../../biometric/dto/verify-face.dto.js';

export const KIOSK_ALLOWED_EVENT_TYPES = [
  AttendanceEventType.check_in,
  AttendanceEventType.check_out,
  AttendanceEventType.break_start,
  AttendanceEventType.break_end,
] as const;

export type KioskAttendanceEventType =
  (typeof KIOSK_ALLOWED_EVENT_TYPES)[number];

export const FALLBACK_ALLOWED_METHODS = [
  AttendanceMethod.pin_fallback,
  AttendanceMethod.qr_fallback,
] as const;

export type FallbackAttendanceMethod =
  (typeof FALLBACK_ALLOWED_METHODS)[number];

export class VerifyFaceAttendanceDto extends VerifyFaceDto {
  @ApiPropertyOptional({
    example: 'https://cdn.faceshift.vn/evidence/thumb-001.jpg',
    description: 'Đường dẫn ảnh bằng chứng thu nhỏ (nếu chính sách công ty bật)',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(500)
  evidenceImageUrl?: string;

  @ApiPropertyOptional({
    enum: KIOSK_ALLOWED_EVENT_TYPES,
    description:
      'Loại sự kiện gợi ý từ Kiosk (mặc định Backend tự suy luận check_in / check_out)',
  })
  @IsOptional()
  @IsIn(KIOSK_ALLOWED_EVENT_TYPES, {
    message:
      'eventType từ Kiosk chỉ được thuộc: check_in, check_out, break_start, break_end.',
  })
  eventType?: KioskAttendanceEventType;
}

export class IssueFallbackCodeDto {
  @ApiPropertyOptional({
    example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    description:
      'UUID nhân sự cần cấp mã dự phòng (bỏ trống nếu nhân viên tự cấp cho bản thân)',
  })
  @IsOptional()
  @IsUUID('4', { message: 'employeeId phải là UUID hợp lệ.' })
  employeeId?: string;
}

export class FallbackCheckinDto {
  @ApiProperty({
    example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    description: 'UUID của thiết bị Kiosk thực hiện chấm công dự phòng',
  })
  @IsUUID('4', { message: 'kioskId phải là UUID hợp lệ.' })
  kioskId!: string;

  @ApiProperty({
    example: 'kiosk-fallback-uuid-001',
    description: 'Khóa chống trùng lặp duy nhất cho sự kiện chấm công dự phòng',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty({ message: 'idempotencyKey không được để trống.' })
  @MaxLength(255)
  idempotencyKey!: string;

  @ApiPropertyOptional({
    example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    description: 'UUID của nhân sự (dùng khi quét mã QR dự phòng)',
  })
  @IsOptional()
  @IsUUID('4', { message: 'employeeId phải là UUID hợp lệ.' })
  employeeId?: string;

  @ApiPropertyOptional({
    example: 'NV002',
    description: 'Mã nhân viên thân thiện để nhập trên bàn phím Kiosk',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @MaxLength(50)
  employeeCode?: string;

  @ApiProperty({
    example: '839201',
    description: 'Mã dự phòng một lần (6 chữ số) còn hiệu lực',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @Matches(/^\d{6}$/, {
    message: 'Mã dự phòng (code) phải gồm đúng 6 chữ số.',
  })
  code!: string;

  @ApiPropertyOptional({
    enum: FALLBACK_ALLOWED_METHODS,
    default: AttendanceMethod.pin_fallback,
    description: 'Phương thức dự phòng: pin_fallback hoặc qr_fallback',
  })
  @IsOptional()
  @IsIn(FALLBACK_ALLOWED_METHODS, {
    message: 'method dự phòng chỉ được là pin_fallback hoặc qr_fallback.',
  })
  method?: FallbackAttendanceMethod;

  @ApiPropertyOptional({ type: () => GeoLocationDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => GeoLocationDto)
  location?: GeoLocationDto;

  @ApiPropertyOptional({
    example: 'https://cdn.faceshift.vn/evidence/fallback-001.jpg',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(500)
  evidenceImageUrl?: string;

  @ApiPropertyOptional({ enum: KIOSK_ALLOWED_EVENT_TYPES })
  @IsOptional()
  @IsIn(KIOSK_ALLOWED_EVENT_TYPES, {
    message:
      'eventType từ Kiosk chỉ được thuộc: check_in, check_out, break_start, break_end.',
  })
  eventType?: KioskAttendanceEventType;
}

export class FilterAttendanceEventDto extends PaginationDto {
  @ApiPropertyOptional({ description: 'Lọc theo chi nhánh' })
  @IsOptional()
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId?: string;

  @ApiPropertyOptional({ description: 'Lọc theo nhân sự' })
  @IsOptional()
  @IsUUID('4', { message: 'employeeId phải là UUID hợp lệ.' })
  employeeId?: string;

  @ApiPropertyOptional({ description: 'Lọc theo ca làm việc' })
  @IsOptional()
  @IsUUID('4', { message: 'shiftId phải là UUID hợp lệ.' })
  shiftId?: string;

  @ApiPropertyOptional({ enum: AttendanceMethod })
  @IsOptional()
  @IsEnum(AttendanceMethod, { message: 'method không hợp lệ.' })
  method?: AttendanceMethod;

  @ApiPropertyOptional({ enum: AttendanceEventType })
  @IsOptional()
  @IsEnum(AttendanceEventType, { message: 'eventType không hợp lệ.' })
  eventType?: AttendanceEventType;

  @ApiPropertyOptional({ example: '2026-12-01' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'startDate phải có định dạng YYYY-MM-DD.',
  })
  startDate?: string;

  @ApiPropertyOptional({ example: '2026-12-31' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'endDate phải có định dạng YYYY-MM-DD.',
  })
  endDate?: string;
}

export const ALLOWED_EVIDENCE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export type EvidenceMimeType = (typeof ALLOWED_EVIDENCE_MIME_TYPES)[number];

export class RequestEvidenceUploadUrlDto {
  @ApiProperty({
    description: 'UUID của thiết bị Kiosk yêu cầu cấp URL tải ảnh minh chứng',
  })
  @IsUUID('4', { message: 'kioskId phải là UUID hợp lệ.' })
  kioskId!: string;

  @ApiPropertyOptional({
    enum: ALLOWED_EVIDENCE_MIME_TYPES,
    default: 'image/jpeg',
    description: 'Định dạng MIME của ảnh chụp minh chứng từ Kiosk',
  })
  @IsOptional()
  @IsIn(ALLOWED_EVIDENCE_MIME_TYPES, {
    message:
      'contentType chỉ được phép là image/jpeg, image/png hoặc image/webp.',
  })
  contentType?: EvidenceMimeType;
}
