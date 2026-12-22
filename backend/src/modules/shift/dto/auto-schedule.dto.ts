import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ShiftStatus } from '@prisma/client';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsOptional,
  IsUUID,
  Matches,
  ValidateIf,
} from 'class-validator';

export class CreateManualShiftDto {
  @ApiProperty({ example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890' })
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId!: string;

  @ApiProperty({ example: 'b2c3d4e5-f6a7-8901-bcde-f12345678901' })
  @IsUUID('4', { message: 'employeeId phải là UUID hợp lệ.' })
  employeeId!: string;

  @ApiProperty({ example: '2026-12-10', description: 'Ngày làm việc (YYYY-MM-DD)' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'workDate phải có định dạng YYYY-MM-DD.',
  })
  workDate!: string;

  @ApiPropertyOptional({
    description: 'UUID khung ca mẫu (bỏ trống nếu xếp ca giờ tùy chỉnh)',
  })
  @IsOptional()
  @IsUUID('4', { message: 'shiftTemplateId phải là UUID hợp lệ.' })
  shiftTemplateId?: string;

  @ApiPropertyOptional({
    example: '08:00',
    description: 'Giờ bắt đầu tùy chỉnh (bắt buộc nếu không dùng shiftTemplateId)',
  })
  @ValidateIf((o: CreateManualShiftDto) => !o.shiftTemplateId)
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'customStartTime phải có định dạng HH:mm.',
  })
  customStartTime?: string;

  @ApiPropertyOptional({
    example: '16:00',
    description: 'Giờ kết thúc tùy chỉnh (bắt buộc nếu không dùng shiftTemplateId)',
  })
  @ValidateIf((o: CreateManualShiftDto) => !o.shiftTemplateId)
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'customEndTime phải có định dạng HH:mm.',
  })
  customEndTime?: string;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  isOvernight?: boolean;

  @ApiPropertyOptional({
    enum: [ShiftStatus.draft, ShiftStatus.published],
    default: ShiftStatus.draft,
  })
  @IsOptional()
  @IsIn([ShiftStatus.draft, ShiftStatus.published], {
    message: 'Khi tạo ca chỉ nhận trạng thái draft hoặc published.',
  })
  status?: ShiftStatus;
}

export class AutoScheduleDto {
  @ApiProperty({ example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890' })
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId!: string;

  @ApiProperty({ example: '2026-12-07' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'startDate phải có định dạng YYYY-MM-DD.',
  })
  startDate!: string;

  @ApiProperty({ example: '2026-12-13' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'endDate phải có định dạng YYYY-MM-DD.',
  })
  endDate!: string;

  @ApiPropertyOptional({
    type: [String],
    description: 'Danh sách khung ca cần xếp tự động (mặc định lấy toàn bộ khung ca của chi nhánh)',
  })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true, message: 'Mỗi phần tử trong shiftTemplateIds phải là UUID.' })
  shiftTemplateIds?: string[];

  @ApiPropertyOptional({
    example: true,
    default: false,
    description: 'true = chạy thử xem trước kết quả không ghi vào Database',
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}

export class FilterShiftCalendarDto {
  @ApiPropertyOptional({ description: 'ID chi nhánh' })
  @IsOptional()
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId?: string;

  @ApiPropertyOptional({ description: 'Lọc theo ID nhân sự' })
  @IsOptional()
  @IsUUID('4', { message: 'employeeId phải là UUID hợp lệ.' })
  employeeId?: string;

  @ApiPropertyOptional({ enum: ShiftStatus })
  @IsOptional()
  @IsEnum(ShiftStatus, { message: 'Trạng thái ca không hợp lệ.' })
  status?: ShiftStatus;

  @ApiProperty({ example: '2026-12-07' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'startDate phải có định dạng YYYY-MM-DD.',
  })
  startDate!: string;

  @ApiProperty({ example: '2026-12-13' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'endDate phải có định dạng YYYY-MM-DD.',
  })
  endDate!: string;
}

export class PublishShiftsDto {
  @ApiProperty({ example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890' })
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId!: string;

  @ApiProperty({ example: '2026-12-07' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'startDate phải có định dạng YYYY-MM-DD.',
  })
  startDate!: string;

  @ApiProperty({ example: '2026-12-13' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'endDate phải có định dạng YYYY-MM-DD.',
  })
  endDate!: string;
}
