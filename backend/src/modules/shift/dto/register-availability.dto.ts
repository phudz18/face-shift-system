import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class AvailabilitySlotInputDto {
  @ApiProperty({ example: '2026-12-14', description: 'Ngày đăng ký (YYYY-MM-DD)' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'date phải có định dạng YYYY-MM-DD.',
  })
  date!: string;

  @ApiProperty({ example: '08:00', description: 'Giờ bắt đầu rảnh/bận (HH:mm)' })
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'startTime phải có định dạng HH:mm.',
  })
  startTime!: string;

  @ApiProperty({ example: '17:00', description: 'Giờ kết thúc rảnh/bận (HH:mm)' })
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'endTime phải có định dạng HH:mm.',
  })
  endTime!: string;

  @ApiPropertyOptional({
    example: true,
    default: true,
    description: 'true = đăng ký rảnh đi làm, false = báo bận không xếp ca',
  })
  @IsOptional()
  @IsBoolean()
  isAvailable?: boolean;

  @ApiPropertyOptional({ example: 'Có thể làm tăng ca buổi tối' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(255)
  note?: string;
}

export class RegisterAvailabilityDto {
  @ApiPropertyOptional({
    description: 'ID nhân sự (chỉ dùng khi Quản lý đăng ký hộ nhân viên)',
  })
  @IsOptional()
  @IsUUID('4', { message: 'employeeId phải là UUID hợp lệ.' })
  employeeId?: string;

  @ApiPropertyOptional({
    type: () => [AvailabilitySlotInputDto],
    description: 'Danh sách nhiều khung lịch rảnh nộp theo tuần',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => AvailabilitySlotInputDto)
  slots?: AvailabilitySlotInputDto[];

  // Hỗ trợ gửi trực tiếp 1 khung đơn lẻ { date, startTime, endTime, isAvailable, note }
  @ApiPropertyOptional({ example: '2026-12-14' })
  @ValidateIf((o: RegisterAvailabilityDto) => !o.slots)
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'date phải có định dạng YYYY-MM-DD.',
  })
  date?: string;

  @ApiPropertyOptional({ example: '08:00' })
  @ValidateIf((o: RegisterAvailabilityDto) => !o.slots)
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'startTime phải có định dạng HH:mm.',
  })
  startTime?: string;

  @ApiPropertyOptional({ example: '17:00' })
  @ValidateIf((o: RegisterAvailabilityDto) => !o.slots)
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'endTime phải có định dạng HH:mm.',
  })
  endTime?: string;

  @ApiPropertyOptional({ example: true, default: true })
  @IsOptional()
  @IsBoolean()
  isAvailable?: boolean;

  @ApiPropertyOptional({ example: 'Rảnh cả ngày' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(255)
  note?: string;
}

export class FilterAvailabilityDto {
  @ApiPropertyOptional({ description: 'Lọc theo chi nhánh' })
  @IsOptional()
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId?: string;

  @ApiPropertyOptional({ description: 'Lọc theo nhân sự' })
  @IsOptional()
  @IsUUID('4', { message: 'employeeId phải là UUID hợp lệ.' })
  employeeId?: string;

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
