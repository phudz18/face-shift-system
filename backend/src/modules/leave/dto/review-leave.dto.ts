import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';

export const LEAVE_REVIEW_ACTIONS = ['approve', 'reject'] as const;
export type LeaveReviewAction = (typeof LEAVE_REVIEW_ACTIONS)[number];

export class ReviewLeaveDto {
  @ApiProperty({
    enum: LEAVE_REVIEW_ACTIONS,
    example: 'approve',
    description: 'Hành động xét duyệt: approve (duyệt) hoặc reject (từ chối)',
  })
  @IsIn(LEAVE_REVIEW_ACTIONS, {
    message: 'action chỉ được là approve hoặc reject.',
  })
  action!: LeaveReviewAction;

  @ApiPropertyOptional({
    example: 'Đồng ý cho nghỉ phép, đã bố trí nhân sự trực thay',
    description:
      'Ghi chú xét duyệt (bắt buộc tối thiểu 5 ký tự khi action = reject)',
  })
  @ValidateIf(
    (o: ReviewLeaveDto) => o.action === 'reject' || o.note !== undefined,
  )
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: 'note phải là chuỗi ký tự.' })
  @ValidateIf((o: ReviewLeaveDto) => o.action === 'reject')
  @IsNotEmpty({ message: 'Bắt buộc nhập lý do (note) khi từ chối đơn nghỉ phép.' })
  @MinLength(5, {
    message: 'Lý do từ chối đơn nghỉ phép phải dài tối thiểu 5 ký tự.',
  })
  @MaxLength(500, { message: 'Ghi chú xét duyệt không vượt quá 500 ký tự.' })
  note?: string;

  @ApiPropertyOptional({
    example: true,
    default: false,
    description:
      'Tự động hủy các ca đã xếp bị trùng trong khoảng ngày nghỉ khi duyệt (mặc định false sẽ cảnh báo 409 nếu có ca trùng)',
  })
  @IsOptional()
  @IsBoolean({ message: 'cancelConflictingShifts phải là kiểu boolean.' })
  cancelConflictingShifts?: boolean;
}

export class CancelLeaveRequestDto {
  @ApiPropertyOptional({
    example: 'Nhân viên đổi kế hoạch đi làm bình thường',
    description:
      'Lý do hủy đơn (tùy chọn khi nhân viên rút đơn pending; bắt buộc >= 5 ký tự khi Quản lý thu hồi đơn approved)',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: 'note phải là chuỗi ký tự.' })
  @MaxLength(500, { message: 'Lý do hủy không vượt quá 500 ký tự.' })
  note?: string;
}
