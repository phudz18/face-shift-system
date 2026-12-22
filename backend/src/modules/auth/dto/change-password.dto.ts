import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class ChangePasswordDto {
  @ApiPropertyOptional({
    example: 'OldPassword@123',
    description:
      'Mật khẩu hiện tại (bắt buộc nếu tài khoản đã có mật khẩu; có thể bỏ trống nếu tài khoản đăng nhập Google lần đầu đặt mật khẩu)',
  })
  @IsOptional()
  @IsString({ message: 'currentPassword phải là chuỗi ký tự.' })
  @MaxLength(128)
  currentPassword?: string;

  @ApiProperty({
    example: 'NewSecurePassword@456',
    description: 'Mật khẩu mới (từ 8 đến 128 ký tự)',
  })
  @IsString({ message: 'newPassword phải là chuỗi ký tự.' })
  @MinLength(8, { message: 'Mật khẩu mới phải có tối thiểu 8 ký tự.' })
  @MaxLength(128, { message: 'Mật khẩu mới tối đa 128 ký tự.' })
  newPassword!: string;
}
