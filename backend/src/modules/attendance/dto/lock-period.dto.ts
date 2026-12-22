import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PaginationDto } from '../../../common/dto/pagination.dto.js';

export class LockPeriodDto {
  @ApiProperty({
    example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    description: 'UUID chi nhánh cần khóa sổ kỳ công',
  })
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId!: string;

  @ApiProperty({
    example: '2026-12',
    description: 'Kỳ công cần khóa theo định dạng YYYY-MM',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, {
    message: 'period phải đúng định dạng YYYY-MM (ví dụ: 2026-12).',
  })
  period!: string;

  @ApiPropertyOptional({
    example: 'Chốt sổ công tháng 12/2026 để chuyển sang tính lương',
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

export class FilterPeriodLockDto extends PaginationDto {
  @ApiPropertyOptional({ description: 'Lọc theo chi nhánh' })
  @IsOptional()
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId?: string;

  @ApiPropertyOptional({ example: 2026, description: 'Lọc theo năm' })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'year phải là số nguyên.' })
  @Min(2000)
  @Max(2100)
  year?: number;
}
