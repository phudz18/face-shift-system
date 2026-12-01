import { ApiProperty } from '@nestjs/swagger';
import { PayBasis } from '@prisma/client';
import {
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsPositive,
  IsString,
  Matches,
  Max,
} from 'class-validator';

export const CONTRACT_TYPES = ['full_time', 'part_time', 'intern'] as const;
export type ContractType = (typeof CONTRACT_TYPES)[number];

export class UpdateCompensationDto {
  @ApiProperty({
    enum: CONTRACT_TYPES,
    example: 'full_time',
    description: 'Loại hợp đồng lao động',
  })
  @IsString()
  @IsIn(CONTRACT_TYPES, {
    message: 'contractType phải thuộc full_time, part_time hoặc intern.',
  })
  contractType!: ContractType;

  @ApiProperty({
    enum: PayBasis,
    example: PayBasis.monthly,
    description: 'Hình thức tính lương (hourly | daily | shift | monthly)',
  })
  @IsEnum(PayBasis, { message: 'payBasis không hợp lệ.' })
  payBasis!: PayBasis;

  @ApiProperty({
    example: 12000000,
    description: 'Đơn giá lương theo hình thức tính lương',
  })
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'rate phải là số với tối đa 2 chữ số thập phân.' },
  )
  @IsPositive({ message: 'rate phải lớn hơn 0.' })
  @Max(9_999_999_999_999.99, { message: 'rate vượt quá giới hạn lưu trữ.' })
  rate!: number;

  @ApiProperty({
    example: '2026-12-01',
    description: 'Ngày bắt đầu áp dụng mức lương (YYYY-MM-DD)',
  })
  @IsString()
  @IsNotEmpty()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'effectiveFrom phải có định dạng YYYY-MM-DD.',
  })
  effectiveFrom!: string;
}
