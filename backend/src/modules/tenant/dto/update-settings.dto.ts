import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsNumber, IsOptional, Max, Min } from 'class-validator';

export class UpdateSettingsDto {
  @ApiPropertyOptional({
    example: 0.85,
    minimum: 0.5,
    maximum: 0.99,
    description: 'Ngưỡng độ tương đồng tối thiểu để công nhận khuôn mặt khớp',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'faceMatchThreshold tối đa 2 chữ số thập phân.' })
  @Min(0.5, { message: 'faceMatchThreshold tối thiểu là 0.50.' })
  @Max(0.99, { message: 'faceMatchThreshold tối đa là 0.99.' })
  faceMatchThreshold?: number;

  @ApiPropertyOptional({
    example: 3,
    minimum: 1,
    maximum: 10,
    description: 'Số lần quẹt mặt thất bại tối đa trước khi chuyển sang PIN/QR dự phòng',
  })
  @IsOptional()
  @IsInt({ message: 'maxFaceRetries phải là số nguyên.' })
  @Min(1, { message: 'maxFaceRetries tối thiểu là 1.' })
  @Max(10, { message: 'maxFaceRetries tối đa là 10.' })
  maxFaceRetries?: number;

  @ApiPropertyOptional({
    example: 12,
    minimum: 1,
    maximum: 24,
    description: 'Số giờ tối đa trước khi hệ thống tự đóng ca nếu quên check-out',
  })
  @IsOptional()
  @IsInt({ message: 'autoClockoutHours phải là số nguyên.' })
  @Min(1, { message: 'autoClockoutHours tối thiểu là 1.' })
  @Max(24, { message: 'autoClockoutHours tối đa là 24.' })
  autoClockoutHours?: number;
}
