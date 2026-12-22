import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsIn,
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

export const SUPPORT_STATUSES = ['pending', 'fulfilled', 'rejected'] as const;
export type SupportStatus = (typeof SUPPORT_STATUSES)[number];

export class CreateSupportRequestDto {
  @ApiProperty({
    example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    description: 'ID chi nhánh đang thiếu nhân sự cần hỗ trợ',
  })
  @IsUUID('4', { message: 'requestingBranchId phải là UUID hợp lệ.' })
  requestingBranchId!: string;

  @ApiProperty({
    example: 'b2c3d4e5-f6a7-8901-bcde-f12345678901',
    description: 'ID chi nhánh được đề nghị cử nhân sự sang hỗ trợ',
  })
  @IsUUID('4', { message: 'providingBranchId phải là UUID hợp lệ.' })
  providingBranchId!: string;

  @ApiProperty({
    example: 'c3d4e5f6-a7b8-9012-cdef-123456789012',
    description: 'ID khung ca tại chi nhánh cần hỗ trợ',
  })
  @IsUUID('4', { message: 'shiftTemplateId phải là UUID hợp lệ.' })
  shiftTemplateId!: string;

  @ApiProperty({ example: '2026-12-12', description: 'Ngày cần hỗ trợ (YYYY-MM-DD)' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'workDate phải có định dạng YYYY-MM-DD.',
  })
  workDate!: string;

  @ApiPropertyOptional({ example: 1, default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  quantity?: number;

  @ApiPropertyOptional({ example: 'Cuối tuần sự kiện khai trương thiếu 1 thu ngân' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class ResolveSupportRequestDto {
  @ApiProperty({
    enum: ['fulfill', 'reject'],
    example: 'fulfill',
    description: 'fulfill = duyệt cử người sang hỗ trợ, reject = từ chối',
  })
  @IsIn(['fulfill', 'reject'], {
    message: 'action chỉ nhận fulfill hoặc reject.',
  })
  action!: 'fulfill' | 'reject';

  @ApiPropertyOptional({
    type: [String],
    description: 'Danh sách UUID nhân sự thuộc chi nhánh cung cấp được cử đi (bắt buộc khi fulfill)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @IsUUID('4', { each: true, message: 'Mỗi ID nhân sự trong assignedEmployeeIds phải là UUID.' })
  assignedEmployeeIds?: string[];
}

export class FilterSupportRequestDto extends PaginationDto {
  @ApiPropertyOptional({ description: 'Lọc theo ID chi nhánh (xin hỗ trợ hoặc cấp hỗ trợ)' })
  @IsOptional()
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId?: string;

  @ApiPropertyOptional({ enum: SUPPORT_STATUSES })
  @IsOptional()
  @IsIn(SUPPORT_STATUSES, { message: 'Trạng thái phiếu hỗ trợ không hợp lệ.' })
  status?: SupportStatus;
}
