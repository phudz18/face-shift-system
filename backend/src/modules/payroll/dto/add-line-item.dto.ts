import { ApiProperty } from '@nestjs/swagger';
import { PayrollItemType } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export const MANUAL_PAYROLL_ITEM_TYPES = [
  PayrollItemType.allowance,
  PayrollItemType.bonus,
  PayrollItemType.tip,
  PayrollItemType.commission,
  PayrollItemType.late_penalty,
] as const;

export type ManualPayrollItemType = (typeof MANUAL_PAYROLL_ITEM_TYPES)[number];

export class AddPayrollLineItemDto {
  @ApiProperty({
    enum: MANUAL_PAYROLL_ITEM_TYPES,
    example: PayrollItemType.bonus,
    description:
      'Loại khoản mục thủ công: allowance | bonus | tip | commission | late_penalty',
  })
  @IsIn(MANUAL_PAYROLL_ITEM_TYPES, {
    message:
      'itemType chỉ được thuộc: allowance, bonus, tip, commission, late_penalty.',
  })
  itemType!: ManualPayrollItemType;

  @ApiProperty({
    example: 500000,
    minimum: 0.01,
    description: 'Số tiền dương của khoản mục (tối đa 2 chữ số thập phân)',
  })
  @Type(() => Number)
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'amount phải là số tối đa 2 chữ số thập phân.' },
  )
  @Min(0.01, { message: 'amount phải lớn hơn 0.' })
  @Max(999_999_999_999, { message: 'amount vượt quá giới hạn cho phép.' })
  amount!: number;

  @ApiProperty({
    example: 'Thưởng đạt chỉ tiêu doanh thu tháng 12',
    description: 'Diễn giải khoản mục lương thủ công (3..450 ký tự)',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty({ message: 'Diễn giải khoản mục (note) không được để trống.' })
  @MinLength(3, { message: 'Diễn giải khoản mục phải dài tối thiểu 3 ký tự.' })
  @MaxLength(450, { message: 'Diễn giải khoản mục không vượt quá 450 ký tự.' })
  note!: string;
}
