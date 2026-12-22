import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';
import { PaginationDto } from '../../../common/dto/pagination.dto.js';

export const KIOSK_STATUSES = ['active', 'inactive'] as const;
export type KioskStatus = (typeof KIOSK_STATUSES)[number];

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

const trimUpperString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

export class CreatePairingTokenDto {
  @ApiProperty({
    example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    description: 'ID chi nhánh đặt thiết bị Kiosk',
  })
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId!: string;
}

export class PairKioskDto {
  @ApiProperty({
    example: '482910',
    description: 'Mã ghép đôi 6 ký tự do Quản trị viên tạo trên Web Admin',
  })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty({ message: 'tokenCode không được để trống.' })
  @MaxLength(10)
  tokenCode!: string;

  @ApiPropertyOptional({
    example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    description: 'ID chi nhánh (tùy chọn để đối chiếu chéo với mã ghép đôi)',
  })
  @IsOptional()
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId?: string;

  @ApiProperty({
    example: 'Máy chấm công Cửa chính Tầng 1',
    description: 'Tên hiển thị của thiết bị Kiosk',
  })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty({ message: 'deviceName không được để trống.' })
  @MaxLength(255)
  deviceName!: string;

  @ApiPropertyOptional({
    example: 'KIOSK_HN_01',
    description: 'Mã định danh thiết bị (tự sinh nếu không truyền)',
  })
  @IsOptional()
  @Transform(trimUpperString)
  @IsString()
  @MaxLength(50)
  @Matches(/^[A-Z0-9_-]+$/, {
    message: 'deviceCode chỉ gồm chữ, số, gạch dưới hoặc gạch ngang.',
  })
  deviceCode?: string;
}

export class UpdateKioskStatusDto {
  @ApiProperty({
    enum: KIOSK_STATUSES,
    example: 'inactive',
    description: 'Trạng thái hoạt động của Kiosk (active | inactive)',
  })
  @IsString()
  @IsIn(KIOSK_STATUSES, { message: 'status chỉ nhận giá trị active hoặc inactive.' })
  status!: KioskStatus;
}

export class FilterKioskDto extends PaginationDto {
  @ApiPropertyOptional({ description: 'Lọc theo ID chi nhánh' })
  @IsOptional()
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId?: string;

  @ApiPropertyOptional({ enum: KIOSK_STATUSES, description: 'Lọc theo trạng thái Kiosk' })
  @IsOptional()
  @IsIn(KIOSK_STATUSES, { message: 'status chỉ nhận giá trị active hoặc inactive.' })
  status?: KioskStatus;
}
