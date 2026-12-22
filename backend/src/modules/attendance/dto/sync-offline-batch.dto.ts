import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AttendanceMethod } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { MAX_OFFLINE_BATCH_SIZE } from '../../../common/constants/system.constant.js';
import { GeoLocationDto } from '../../biometric/dto/verify-face.dto.js';
import {
  KIOSK_ALLOWED_EVENT_TYPES,
  type KioskAttendanceEventType,
} from './checkin-event.dto.js';

export const KIOSK_OFFLINE_ALLOWED_METHODS = [
  AttendanceMethod.face_id,
  AttendanceMethod.pin_fallback,
  AttendanceMethod.qr_fallback,
] as const;

export type KioskOfflineAttendanceMethod =
  (typeof KIOSK_OFFLINE_ALLOWED_METHODS)[number];

export class OfflineAttendanceEventItemDto {
  @ApiProperty({
    example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    description: 'UUID của nhân sự đã được Kiosk xác thực cục bộ khi mất mạng',
  })
  @IsUUID('4', { message: 'employeeId trong lô offline phải là UUID hợp lệ.' })
  employeeId!: string;

  @ApiProperty({
    enum: KIOSK_OFFLINE_ALLOWED_METHODS,
    example: AttendanceMethod.face_id,
  })
  @IsIn(KIOSK_OFFLINE_ALLOWED_METHODS, {
    message:
      'method trong lô offline chỉ được thuộc: face_id, pin_fallback, qr_fallback.',
  })
  method!: KioskOfflineAttendanceMethod;

  @ApiProperty({
    example: 'offline-uuid-001',
    description: 'Khóa chống trùng lặp do thiết bị Kiosk sinh ra',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty({ message: 'idempotencyKey không được để trống.' })
  @MaxLength(255)
  idempotencyKey!: string;

  @ApiProperty({
    example: 101,
    description: 'Số thứ tự tăng dần trên bộ nhớ cục bộ của Kiosk',
  })
  @Type(() => Number)
  @IsInt({ message: 'deviceSequence phải là số nguyên.' })
  @Min(0)
  deviceSequence!: number;

  @ApiProperty({
    example: '2026-12-09T07:55:00.000Z',
    description: 'Thời điểm thực tế diễn ra sự kiện tại Kiosk (ISO 8601 UTC)',
  })
  @IsDateString(
    { strict: true },
    { message: 'occurredAt phải là chuỗi thời gian ISO 8601 hợp lệ.' },
  )
  occurredAt!: string;

  @ApiPropertyOptional({ enum: KIOSK_ALLOWED_EVENT_TYPES })
  @IsOptional()
  @IsIn(KIOSK_ALLOWED_EVENT_TYPES, {
    message:
      'eventType trong lô offline chỉ được thuộc: check_in, check_out, break_start, break_end.',
  })
  eventType?: KioskAttendanceEventType;

  @ApiPropertyOptional({ type: () => GeoLocationDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => GeoLocationDto)
  location?: GeoLocationDto;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(500)
  evidenceImageUrl?: string;
}

export class SyncOfflineBatchDto {
  @ApiProperty({
    example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    description: 'UUID của thiết bị Kiosk gửi gói đồng bộ ngoại tuyến',
  })
  @IsUUID('4', { message: 'kioskId phải là UUID hợp lệ.' })
  kioskId!: string;

  @ApiProperty({
    type: () => [OfflineAttendanceEventItemDto],
    description: `Danh sách sự kiện chấm công lưu ngoại tuyến (tối đa ${MAX_OFFLINE_BATCH_SIZE} sự kiện/lần)`,
  })
  @IsArray({ message: 'events phải là một mảng.' })
  @ArrayMinSize(1, { message: 'Lô đồng bộ phải chứa ít nhất 1 sự kiện.' })
  @ArrayMaxSize(MAX_OFFLINE_BATCH_SIZE, {
    message: `Mỗi lô đồng bộ tối đa ${MAX_OFFLINE_BATCH_SIZE} sự kiện.`,
  })
  @ValidateNested({ each: true })
  @Type(() => OfflineAttendanceEventItemDto)
  events!: OfflineAttendanceEventItemDto[];
}
