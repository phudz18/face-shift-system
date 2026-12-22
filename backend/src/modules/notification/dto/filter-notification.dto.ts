import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';
import { PaginationDto } from '../../../common/dto/pagination.dto.js';

export const NOTIFICATION_TYPES = {
  SHIFT_PUBLISHED: 'SHIFT_PUBLISHED',
  SHIFT_SWAP_REQUESTED: 'SHIFT_SWAP_REQUESTED',
  SHIFT_SWAP_PEER_RESPONDED: 'SHIFT_SWAP_PEER_RESPONDED',
  SHIFT_SWAP_RESOLVED: 'SHIFT_SWAP_RESOLVED',
  ATTENDANCE_ADJUSTED: 'ATTENDANCE_ADJUSTED',
  LEAVE_REQUEST_SUBMITTED: 'LEAVE_REQUEST_SUBMITTED',
  LEAVE_REQUEST_REVIEWED: 'LEAVE_REQUEST_REVIEWED',
  PAYROLL_SUBMITTED: 'PAYROLL_SUBMITTED',
  PAYROLL_PUBLISHED: 'PAYROLL_PUBLISHED',
} as const;

export type NotificationTypeCode =
  (typeof NOTIFICATION_TYPES)[keyof typeof NOTIFICATION_TYPES];

export class FilterNotificationDto extends PaginationDto {
  @ApiPropertyOptional({
    example: false,
    description: 'Chỉ lọc các thông báo chưa đọc (readAt = null)',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return value;
  })
  @IsBoolean({ message: 'unreadOnly phải là kiểu boolean.' })
  unreadOnly?: boolean;

  @ApiPropertyOptional({
    example: 'LEAVE_REQUEST_REVIEWED',
    description: 'Lọc theo mã loại sự kiện thông báo',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(50)
  type?: string;
}
