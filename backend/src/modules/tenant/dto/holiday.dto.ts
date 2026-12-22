import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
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
  ValidateIf,
} from 'class-validator';

export class FilterHolidayDto {
  @ApiPropertyOptional({
    example: 2026,
    description: 'Lọc danh sách ngày nghỉ lễ theo năm dương lịch (2000..2100)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'year phải là số nguyên.' })
  @Min(2000)
  @Max(2100)
  year?: number;

  @ApiPropertyOptional({
    description:
      'Lọc ngày nghỉ lễ áp dụng cho 1 chi nhánh cụ thể (bao gồm cả ngày lễ toàn công ty branchId = null)',
  })
  @IsOptional()
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId?: string;
}

export class CreateHolidayDto {
  @ApiProperty({ example: 'Quốc khánh 2/9' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty({ message: 'Tên ngày nghỉ lễ không được để trống.' })
  @MaxLength(255)
  name!: string;

  @ApiProperty({
    example: '2026-09-02',
    description: 'Ngày bắt đầu nghỉ lễ (YYYY-MM-DD)',
  })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'startDate phải có định dạng YYYY-MM-DD.',
  })
  startDate!: string;

  @ApiProperty({
    example: '2026-09-02',
    description: 'Ngày kết thúc nghỉ lễ (YYYY-MM-DD, >= startDate)',
  })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'endDate phải có định dạng YYYY-MM-DD.',
  })
  endDate!: string;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'UUID chi nhánh áp dụng riêng; để trống hoặc null nếu áp dụng cho toàn bộ công ty',
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId?: string | null;

  @ApiPropertyOptional({
    example: true,
    default: true,
    description: 'Có tính hưởng nguyên lương cho nhân sự nghỉ lễ hay không',
  })
  @IsOptional()
  @IsBoolean({ message: 'isPaid phải là kiểu boolean.' })
  isPaid?: boolean;

  @ApiPropertyOptional({
    example: 3.0,
    default: 3.0,
    description:
      'Tổng hệ số nhân lương nếu nhân sự đi làm vào ngày lễ (ví dụ 3.0 = 300% theo Luật Lao động)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'multiplierRate tối đa 2 chữ số thập phân.' },
  )
  @Min(1, { message: 'multiplierRate tối thiểu là 1.00.' })
  @Max(10, { message: 'multiplierRate tối đa là 10.00.' })
  multiplierRate?: number;
}

export class UpdateHolidayDto {
  @ApiPropertyOptional({ example: 'Nghỉ lễ Quốc khánh 2/9' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty({ message: 'Tên ngày nghỉ lễ không được để trống.' })
  @MaxLength(255)
  name?: string;

  @ApiPropertyOptional({ example: '2026-09-02' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'startDate phải có định dạng YYYY-MM-DD.',
  })
  startDate?: string;

  @ApiPropertyOptional({ example: '2026-09-03' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'endDate phải có định dạng YYYY-MM-DD.',
  })
  endDate?: string;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'UUID chi nhánh áp dụng riêng; truyền null để chuyển thành ngày lễ toàn công ty',
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId?: string | null;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean({ message: 'isPaid phải là kiểu boolean.' })
  isPaid?: boolean;

  @ApiPropertyOptional({ example: 3.0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'multiplierRate tối đa 2 chữ số thập phân.' },
  )
  @Min(1, { message: 'multiplierRate tối thiểu là 1.00.' })
  @Max(10, { message: 'multiplierRate tối đa là 10.00.' })
  multiplierRate?: number;
}
