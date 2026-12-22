import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PayrollStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsNumber,
  IsOptional,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { PaginationDto } from '../../../common/dto/pagination.dto.js';

export const PAYROLL_POLICY_TYPES = [
  'standard_daily_hours',
  'standard_monthly_days',
  'overtime_multiplier',
  'late_penalty_per_minute',
  'social_insurance_rate',
  'personal_deduction_amount',
  'flat_tax_rate',
] as const;

export type PayrollPolicyType = (typeof PAYROLL_POLICY_TYPES)[number];

export const PAYROLL_REVIEW_ACTIONS = ['approve', 'reject'] as const;
export type PayrollReviewAction = (typeof PAYROLL_REVIEW_ACTIONS)[number];

export class CreatePayrollPolicyDto {
  @ApiProperty({
    enum: PAYROLL_POLICY_TYPES,
    example: 'overtime_multiplier',
    description: 'Mã tham số chính sách tính lương chuẩn của doanh nghiệp',
  })
  @IsIn(PAYROLL_POLICY_TYPES, {
    message: 'Mã chính sách (type) không thuộc danh mục tham số chuẩn.',
  })
  type!: PayrollPolicyType;

  @ApiProperty({
    example: 1.5,
    minimum: 0,
    description: 'Giá trị tỷ lệ / hệ số / đơn giá (tối đa 4 chữ số thập phân)',
  })
  @Type(() => Number)
  @IsNumber(
    { maxDecimalPlaces: 4 },
    { message: 'rate phải là số tối đa 4 chữ số thập phân.' },
  )
  @Min(0, { message: 'rate không được nhỏ hơn 0.' })
  @Max(999_999_999_999, { message: 'rate vượt quá giới hạn cho phép.' })
  rate!: number;

  @ApiProperty({
    example: '2026-12-01',
    description: 'Ngày bắt đầu áp dụng chính sách (YYYY-MM-DD)',
  })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'effectiveFrom phải có định dạng YYYY-MM-DD.',
  })
  effectiveFrom!: string;
}

export class GeneratePayrollDto {
  @ApiProperty({
    example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    description: 'UUID chi nhánh cần chạy tính lương',
  })
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId!: string;

  @ApiProperty({
    example: '2026-12',
    description: 'Kỳ tính lương theo định dạng YYYY-MM',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, {
    message: 'period phải đúng định dạng YYYY-MM (ví dụ: 2026-12).',
  })
  period!: string;

  @ApiPropertyOptional({
    example: false,
    default: false,
    description:
      'Xóa cả các khoản thưởng / phụ cấp / tip Kế toán đã nhập tay khi tính lại (mặc định false sẽ giữ lại)',
  })
  @IsOptional()
  @IsBoolean({ message: 'resetManualItems phải là kiểu boolean.' })
  resetManualItems?: boolean;

  @ApiPropertyOptional({
    example: false,
    default: false,
    description:
      'Chạy tính lương bất đồng bộ qua hàng đợi BullMQ (dành cho chi nhánh quy mô lớn)',
  })
  @IsOptional()
  @IsBoolean({ message: 'async phải là kiểu boolean.' })
  async?: boolean;
}

export class FilterPayrollRecordDto extends PaginationDto {
  @ApiPropertyOptional({ description: 'Lọc theo chi nhánh' })
  @IsOptional()
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId?: string;

  @ApiPropertyOptional({ description: 'Lọc theo nhân sự' })
  @IsOptional()
  @IsUUID('4', { message: 'employeeId phải là UUID hợp lệ.' })
  employeeId?: string;

  @ApiPropertyOptional({ example: '2026-12', description: 'Lọc theo kỳ YYYY-MM' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, {
    message: 'period phải đúng định dạng YYYY-MM.',
  })
  period?: string;

  @ApiPropertyOptional({ enum: PayrollStatus })
  @IsOptional()
  @IsEnum(PayrollStatus, { message: 'status không hợp lệ.' })
  status?: PayrollStatus;
}

export class PayrollPeriodActionDto {
  @ApiProperty({
    example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    description: 'UUID chi nhánh của kỳ lương',
  })
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId!: string;

  @ApiProperty({
    example: '2026-12',
    description: 'Kỳ lương theo định dạng YYYY-MM',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, {
    message: 'period phải đúng định dạng YYYY-MM.',
  })
  period!: string;
}

export class ReviewPayrollPeriodDto extends PayrollPeriodActionDto {
  @ApiProperty({
    enum: PAYROLL_REVIEW_ACTIONS,
    example: 'approve',
    description:
      'approve = phê duyệt (chuyển sang reviewed); reject = trả về nháp (chuyển về draft)',
  })
  @IsIn(PAYROLL_REVIEW_ACTIONS, {
    message: 'action chỉ được là approve hoặc reject.',
  })
  action!: PayrollReviewAction;
}
