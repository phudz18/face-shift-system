import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AttendanceSummaryStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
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
  ValidateIf,
} from 'class-validator';
import { PaginationDto } from '../../../common/dto/pagination.dto.js';

export class AdjustAttendanceDto {
  @ApiPropertyOptional({
    example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    description:
      'UUID dòng tổng hợp công cần điều chỉnh (nếu chưa có dòng công, có thể truyền employeeId + date)',
  })
  @IsOptional()
  @IsUUID('4', { message: 'summaryId phải là UUID hợp lệ.' })
  summaryId?: string;

  @ApiPropertyOptional({
    example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    description:
      'UUID nhân sự (dùng khi bổ sung công cho ngày chưa có dòng tổng hợp)',
  })
  @ValidateIf((o: AdjustAttendanceDto) => !o.summaryId)
  @IsUUID('4', {
    message: 'Cần cung cấp summaryId hoặc cặp (employeeId, date) hợp lệ.',
  })
  employeeId?: string;

  @ApiPropertyOptional({
    example: '2026-12-09',
    description: 'Ngày hạch toán công YYYY-MM-DD (khi không truyền summaryId)',
  })
  @ValidateIf((o: AdjustAttendanceDto) => !o.summaryId)
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'date phải có định dạng YYYY-MM-DD.',
  })
  date?: string;

  @ApiPropertyOptional({
    example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    description: 'UUID ca làm việc gắn với dòng công (tùy chọn)',
  })
  @IsOptional()
  @IsUUID('4', { message: 'shiftId phải là UUID hợp lệ.' })
  shiftId?: string;

  @ApiPropertyOptional({
    example: '2026-12-09T01:00:00.000Z',
    nullable: true,
    description: 'Giờ vào thực tế điều chỉnh (ISO 8601 UTC hoặc null)',
  })
  @ValidateIf(
    (_o: AdjustAttendanceDto, v: unknown) => v !== undefined && v !== null,
  )
  @IsDateString(
    { strict: true },
    { message: 'firstCheckIn phải là chuỗi thời gian ISO 8601 hợp lệ.' },
  )
  firstCheckIn?: string | null;

  @ApiPropertyOptional({
    example: '2026-12-09T10:00:00.000Z',
    nullable: true,
    description: 'Giờ ra thực tế điều chỉnh (ISO 8601 UTC hoặc null)',
  })
  @ValidateIf(
    (_o: AdjustAttendanceDto, v: unknown) => v !== undefined && v !== null,
  )
  @IsDateString(
    { strict: true },
    { message: 'lastCheckOut phải là chuỗi thời gian ISO 8601 hợp lệ.' },
  )
  lastCheckOut?: string | null;

  @ApiPropertyOptional({
    example: 8,
    minimum: 0,
    maximum: 24,
    description: 'Số giờ làm việc thực tế sau điều chỉnh',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'actualWorkHours phải là số tối đa 2 chữ số thập phân.' },
  )
  @Min(0)
  @Max(24)
  actualWorkHours?: number;

  @ApiPropertyOptional({
    example: 0,
    minimum: 0,
    maximum: 16,
    description: 'Số giờ làm thêm (Overtime) sau điều chỉnh',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'overtimeHours phải là số tối đa 2 chữ số thập phân.' },
  )
  @Min(0)
  @Max(16)
  overtimeHours?: number;

  @ApiPropertyOptional({ example: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'lateMinutes phải là số nguyên.' })
  @Min(0)
  @Max(1440)
  lateMinutes?: number;

  @ApiPropertyOptional({ example: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'earlyLeaveMinutes phải là số nguyên.' })
  @Min(0)
  @Max(1440)
  earlyLeaveMinutes?: number;

  @ApiPropertyOptional({ enum: AttendanceSummaryStatus })
  @IsOptional()
  @IsEnum(AttendanceSummaryStatus, { message: 'status không hợp lệ.' })
  status?: AttendanceSummaryStatus;

  @ApiProperty({
    example:
      'Nhân viên đi gặp khách hàng buổi chiều về thẳng, có xác nhận của Quản lý chi nhánh',
    description: 'Lý do điều chỉnh công bắt buộc (5..500 ký tự)',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty({ message: 'reason (lý do điều chỉnh) là bắt buộc.' })
  @MinLength(5, { message: 'Lý do điều chỉnh phải dài tối thiểu 5 ký tự.' })
  @MaxLength(500, { message: 'Lý do điều chỉnh không vượt quá 500 ký tự.' })
  reason!: string;
}

export class FilterDailySummaryDto extends PaginationDto {
  @ApiPropertyOptional({ description: 'Lọc theo chi nhánh' })
  @IsOptional()
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId?: string;

  @ApiPropertyOptional({ description: 'Lọc theo phòng ban' })
  @IsOptional()
  @IsUUID('4', { message: 'departmentId phải là UUID hợp lệ.' })
  departmentId?: string;

  @ApiPropertyOptional({ description: 'Lọc theo nhân sự' })
  @IsOptional()
  @IsUUID('4', { message: 'employeeId phải là UUID hợp lệ.' })
  employeeId?: string;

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

  @ApiPropertyOptional({ enum: AttendanceSummaryStatus })
  @IsOptional()
  @IsEnum(AttendanceSummaryStatus, { message: 'status không hợp lệ.' })
  status?: AttendanceSummaryStatus;

  @ApiPropertyOptional({
    description: 'Chỉ lọc các dòng đã Check-in nhưng thiếu Check-out',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return value;
  })
  @IsBoolean({ message: 'missingCheckoutOnly phải là boolean.' })
  missingCheckoutOnly?: boolean;
}
