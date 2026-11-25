import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';

export class RefreshTokenDto {
  @ApiProperty({
    example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
    description: 'Refresh Token đang còn hiệu lực của phiên hiện tại',
  })
  @IsString({ message: 'refreshToken phải là chuỗi ký tự.' })
  @IsNotEmpty({ message: 'refreshToken không được để trống.' })
  refreshToken!: string;
}
