import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { PaginationDto } from '../../../common/dto/pagination.dto.js';

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

const trimUpperString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

export class CreateShiftTemplateDto {
  @ApiProperty({ example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890' })
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId!: string;

  @ApiProperty({ example: 'Ca Sáng Chuẩn' })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty({ message: 'Tên khung ca không được để trống.' })
  @MaxLength(255)
  name!: string;

  @ApiProperty({ example: 'CA_SANG' })
  @Transform(trimUpperString)
  @IsString()
  @IsNotEmpty({ message: 'Mã khung ca không được để trống.' })
  @MaxLength(50)
  @Matches(/^[A-Z0-9_-]+$/, {
    message: 'Mã khung ca chỉ gồm chữ, số, gạch dưới hoặc gạch ngang.',
  })
  code!: string;

  @ApiProperty({ example: '08:00', description: 'Giờ bắt đầu ca (HH:mm)' })
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'startTime phải có định dạng HH:mm.',
  })
  startTime!: string;

  @ApiProperty({ example: '16:00', description: 'Giờ kết thúc ca (HH:mm)' })
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'endTime phải có định dạng HH:mm.',
  })
  endTime!: string;

  @ApiPropertyOptional({
    example: false,
    default: false,
    description: 'Ca qua đêm vắt sang ngày hôm sau (ví dụ 22:00 -> 06:00)',
  })
  @IsOptional()
  @IsBoolean()
  isOvernight?: boolean;

  @ApiPropertyOptional({ example: 60, default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(480)
  breakDurationMinutes?: number;

  @ApiPropertyOptional({ example: 5, default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(180)
  allowLateMinutes?: number;

  @ApiPropertyOptional({ example: 5, default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(180)
  allowEarlyLeaveMinutes?: number;

  @ApiPropertyOptional({ example: 1, default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  minEmployees?: number;

  @ApiPropertyOptional({
    nullable: true,
    example: 5,
    description: 'Số nhân sự tối đa (null = không giới hạn)',
  })
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  maxEmployees?: number | null;
}

export class UpdateShiftTemplateDto {
  @ApiPropertyOptional({ example: 'Ca Sáng Chuẩn' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  name?: string;

  @ApiPropertyOptional({ example: 'CA_SANG' })
  @IsOptional()
  @Transform(trimUpperString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  @Matches(/^[A-Z0-9_-]+$/, {
    message: 'Mã khung ca chỉ gồm chữ, số, gạch dưới hoặc gạch ngang.',
  })
  code?: string;

  @ApiPropertyOptional({ example: '08:00' })
  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'startTime phải có định dạng HH:mm.',
  })
  startTime?: string;

  @ApiPropertyOptional({ example: '16:00' })
  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'endTime phải có định dạng HH:mm.',
  })
  endTime?: string;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  isOvernight?: boolean;

  @ApiPropertyOptional({ example: 60 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(480)
  breakDurationMinutes?: number;

  @ApiPropertyOptional({ example: 5 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(180)
  allowLateMinutes?: number;

  @ApiPropertyOptional({ example: 5 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(180)
  allowEarlyLeaveMinutes?: number;

  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  minEmployees?: number;

  @ApiPropertyOptional({ nullable: true, example: 5 })
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  maxEmployees?: number | null;
}

export class FilterShiftTemplateDto extends PaginationDto {
  @ApiPropertyOptional({ description: 'Lọc theo ID chi nhánh' })
  @IsOptional()
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId?: string;
}
