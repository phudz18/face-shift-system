import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { LeaveCategory, LeaveStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { PaginationDto } from '../../../common/dto/pagination.dto.js';

export class CreateLeaveRequestDto {
  @ApiPropertyOptional({
    example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    description:
      'UUID nhân sự (bỏ trống nếu nhân viên tự nộp; truyền vào khi Owner/Manager nộp hộ)',
  })
  @IsOptional()
  @IsUUID('4', { message: 'employeeId phải là UUID hợp lệ.' })
  employeeId?: string;

  @ApiProperty({
    enum: LeaveCategory,
    example: LeaveCategory.annual,
    description: 'Loại nghỉ phép: annual | sick | maternity | unpaid | other',
  })
  @IsEnum(LeaveCategory, { message: 'Loại nghỉ phép (category) không hợp lệ.' })
  category!: LeaveCategory;

  @ApiProperty({
    example: '2026-12-21',
    description: 'Ngày bắt đầu nghỉ (YYYY-MM-DD)',
  })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'startDate phải có định dạng YYYY-MM-DD.',
  })
  startDate!: string;

  @ApiProperty({
    example: '2026-12-23',
    description: 'Ngày kết thúc nghỉ (YYYY-MM-DD, phải cùng năm với startDate)',
  })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'endDate phải có định dạng YYYY-MM-DD.',
  })
  endDate!: string;

  @ApiPropertyOptional({
    example: false,
    default: false,
    description:
      'Nghỉ nửa ngày (0.5 ngày — chỉ hợp lệ khi startDate === endDate)',
  })
  @IsOptional()
  @IsBoolean({ message: 'halfDay phải là kiểu boolean.' })
  halfDay?: boolean;

  @ApiProperty({
    example: 'Xin nghỉ phép năm về quê giải quyết việc gia đình',
    description: 'Lý do xin nghỉ phép (5..500 ký tự)',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty({ message: 'Lý do nghỉ phép (reason) không được để trống.' })
  @MinLength(5, { message: 'Lý do nghỉ phép phải dài tối thiểu 5 ký tự.' })
  @MaxLength(500, { message: 'Lý do nghỉ phép không vượt quá 500 ký tự.' })
  reason!: string;
}

export class FilterLeaveRequestDto extends PaginationDto {
  @ApiPropertyOptional({ description: 'Lọc theo chi nhánh' })
  @IsOptional()
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId?: string;

  @ApiPropertyOptional({ description: 'Lọc theo nhân sự' })
  @IsOptional()
  @IsUUID('4', { message: 'employeeId phải là UUID hợp lệ.' })
  employeeId?: string;

  @ApiPropertyOptional({ enum: LeaveStatus })
  @IsOptional()
  @IsEnum(LeaveStatus, { message: 'Trạng thái đơn (status) không hợp lệ.' })
  status?: LeaveStatus;

  @ApiPropertyOptional({ enum: LeaveCategory })
  @IsOptional()
  @IsEnum(LeaveCategory, { message: 'Loại nghỉ phép (category) không hợp lệ.' })
  category?: LeaveCategory;

  @ApiPropertyOptional({
    example: '2026-12-01',
    description: 'Lọc các đơn giao với khoảng từ ngày YYYY-MM-DD',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'startDate phải có định dạng YYYY-MM-DD.',
  })
  startDate?: string;

  @ApiPropertyOptional({
    example: '2026-12-31',
    description: 'Lọc các đơn giao với khoảng đến ngày YYYY-MM-DD',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'endDate phải có định dạng YYYY-MM-DD.',
  })
  endDate?: string;
}

export class FilterLeaveBalanceDto extends PaginationDto {
  @ApiPropertyOptional({ description: 'Lọc theo chi nhánh' })
  @IsOptional()
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId?: string;

  @ApiPropertyOptional({ description: 'Lọc theo nhân sự' })
  @IsOptional()
  @IsUUID('4', { message: 'employeeId phải là UUID hợp lệ.' })
  employeeId?: string;

  @ApiPropertyOptional({
    example: 2026,
    description: 'Năm dương lịch của quỹ phép (mặc định năm hiện tại)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'year phải là số nguyên.' })
  @Min(2000)
  @Max(2100)
  year?: number;
}

export class UpsertLeaveBalanceDto {
  @ApiProperty({
    example: 12,
    minimum: 0,
    maximum: 60,
    description: 'Tổng số ngày phép năm được cấp (0..60, bội số của 0.5)',
  })
  @Type(() => Number)
  @IsNumber(
    { maxDecimalPlaces: 1 },
    { message: 'totalAccrued phải là số tối đa 1 chữ số thập phân.' },
  )
  @Min(0, { message: 'totalAccrued không được âm.' })
  @Max(60, { message: 'totalAccrued không vượt quá 60 ngày/năm.' })
  totalAccrued!: number;

  @ApiPropertyOptional({
    example: 'Cộng thêm 2 ngày phép thâm niên',
    maxLength: 255,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(255)
  note?: string;
}
