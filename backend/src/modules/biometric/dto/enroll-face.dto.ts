import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { VECTOR_DIMENSIONS } from '../../../common/constants/system.constant.js';

export const FACE_ANGLE_LABELS = [
  'front',
  'left_45',
  'right_45',
  'up_15',
  'down_15',
] as const;
export type FaceAngleLabel = (typeof FACE_ANGLE_LABELS)[number];

export class GrantBiometricConsentDto {
  @ApiProperty({
    example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    description: 'UUID của nhân sự xác nhận đồng thuận thu thập sinh trắc học',
  })
  @IsUUID('4', { message: 'employeeId phải là UUID hợp lệ.' })
  employeeId!: string;
}

export class EnrollFaceDto {
  @ApiProperty({
    example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    description: 'UUID của nhân sự đăng ký mẫu mặt',
  })
  @IsUUID('4', { message: 'employeeId phải là UUID hợp lệ.' })
  employeeId!: string;

  @ApiProperty({
    enum: FACE_ANGLE_LABELS,
    example: 'front',
    description: 'Góc khuôn mặt thu thập (front, left_45, right_45...)',
  })
  @IsString()
  @IsIn(FACE_ANGLE_LABELS, {
    message: 'angleLabel phải thuộc front, left_45, right_45, up_15 hoặc down_15.',
  })
  angleLabel!: FaceAngleLabel;

  @ApiPropertyOptional({
    example: 'mobilefacenet_v1',
    default: 'mobilefacenet_v1',
    description: 'Phiên bản mô hình trích xuất đặc trưng khuôn mặt',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  modelVersion?: string;

  @ApiProperty({
    type: [Number],
    description: 'Mảng đúng 512 số thực chuẩn hóa đại diện cho khuôn mặt',
  })
  @IsArray({ message: 'descriptor phải là mảng số thực.' })
  @ArrayMinSize(VECTOR_DIMENSIONS, {
    message: `descriptor phải có đúng ${VECTOR_DIMENSIONS} chiều.`,
  })
  @ArrayMaxSize(VECTOR_DIMENSIONS, {
    message: `descriptor phải có đúng ${VECTOR_DIMENSIONS} chiều.`,
  })
  @IsNumber(
    { allowNaN: false, allowInfinity: false },
    { each: true, message: 'Mỗi phần tử trong descriptor phải là số thực hữu hạn.' },
  )
  descriptor!: number[];
}

export class DeleteBiometricDto {
  @ApiPropertyOptional({
    example: 'Nhân sự yêu cầu thu hồi và xóa dữ liệu sinh trắc học',
    description: 'Lý do xóa dữ liệu sinh trắc học (ghi vào biometric_deletion_logs)',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(255)
  reason?: string;
}
