import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { VECTOR_DIMENSIONS } from '../../../common/constants/system.constant.js';

export class GeoLocationDto {
  @ApiProperty({ example: 21.0285, minimum: -90, maximum: 90 })
  @IsNumber({}, { message: 'latitude phải là số.' })
  @Min(-90)
  @Max(90)
  latitude!: number;

  @ApiProperty({ example: 105.8542, minimum: -180, maximum: 180 })
  @IsNumber({}, { message: 'longitude phải là số.' })
  @Min(-180)
  @Max(180)
  longitude!: number;
}

export class VerifyFaceDto {
  @ApiProperty({
    example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    description: 'UUID của thiết bị Kiosk gửi yêu cầu nhận diện',
  })
  @IsUUID('4', { message: 'kioskId phải là UUID hợp lệ.' })
  kioskId!: string;

  @ApiProperty({
    example: 'kiosk-event-uuid-001',
    description: 'Khóa chống trùng lặp duy nhất cho mỗi sự kiện quét mặt',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty({ message: 'idempotencyKey không được để trống.' })
  @MaxLength(255)
  idempotencyKey!: string;

  @ApiProperty({
    type: [Number],
    description: 'Mảng 512 số thực trích xuất từ khuôn mặt vừa quét tại Kiosk',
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

  @ApiPropertyOptional({
    example: 'mobilefacenet_v1',
    description: 'Phiên bản mô hình AI trích xuất vector (để lọc đúng không gian vector)',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  modelVersion?: string;

  @ApiPropertyOptional({
    example: true,
    default: true,
    description: 'Kết quả kiểm tra thực thể sống (Liveness Detection) trên Edge AI',
  })
  @IsOptional()
  @IsBoolean({ message: 'livenessPassed phải là kiểu boolean.' })
  livenessPassed?: boolean;

  @ApiPropertyOptional({ type: () => GeoLocationDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => GeoLocationDto)
  location?: GeoLocationDto;
}
