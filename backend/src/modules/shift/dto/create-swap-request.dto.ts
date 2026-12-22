import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { PaginationDto } from '../../../common/dto/pagination.dto.js';

export const SWAP_STATUSES = [
  'pending',
  'peer_approved',
  'approved',
  'rejected',
  'cancelled',
] as const;
export type SwapStatus = (typeof SWAP_STATUSES)[number];

export class CreateSwapRequestDto {
  @ApiProperty({
    example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    description: 'UUID ca làm việc của người gửi yêu cầu',
  })
  @IsUUID('4', { message: 'requestorShiftId phải là UUID hợp lệ.' })
  requestorShiftId!: string;

  @ApiProperty({
    example: 'b2c3d4e5-f6a7-8901-bcde-f12345678901',
    description: 'UUID đồng nghiệp được nhờ nhận ca / đổi ca',
  })
  @IsUUID('4', { message: 'targetEmployeeId phải là UUID hợp lệ.' })
  targetEmployeeId!: string;

  @ApiPropertyOptional({
    nullable: true,
    description: 'UUID ca của đồng nghiệp (để trống/null nếu nhờ làm thay 1 chiều)',
  })
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsUUID('4', { message: 'targetShiftId phải là UUID hợp lệ.' })
  targetShiftId?: string | null;

  @ApiProperty({ example: 'Bận lịch thi học kỳ buổi sáng' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty({ message: 'Lý do đổi ca không được để trống.' })
  @MaxLength(500)
  reason!: string;
}

export class PeerRespondSwapDto {
  @ApiProperty({
    example: true,
    description: 'true = đồng nghiệp đồng ý đổi ca, false = từ chối',
  })
  @IsBoolean({ message: 'accept phải là kiểu boolean.' })
  accept!: boolean;
}

export class ReviewSwapRequestDto {
  @ApiPropertyOptional({
    example: true,
    default: true,
    description: 'true = Quản lý duyệt hoán đổi ca, false = từ chối',
  })
  @IsOptional()
  @IsBoolean({ message: 'approved phải là kiểu boolean.' })
  approved?: boolean;
}

export class FilterSwapRequestDto extends PaginationDto {
  @ApiPropertyOptional({ description: 'Lọc theo ID chi nhánh' })
  @IsOptional()
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId?: string;

  @ApiPropertyOptional({ enum: SWAP_STATUSES })
  @IsOptional()
  @IsIn(SWAP_STATUSES, { message: 'Trạng thái yêu cầu đổi ca không hợp lệ.' })
  status?: SwapStatus;
}
