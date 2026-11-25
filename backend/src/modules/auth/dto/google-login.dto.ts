import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';

export class GoogleLoginDto {
  @ApiProperty({
    example: 'eyJhbGciOiJSUzI1NiIsImtpZCI6...',
    description: 'Google OIDC ID Token nhận từ Google SDK trên Client',
  })
  @IsString({ message: 'idToken phải là chuỗi ký tự.' })
  @IsNotEmpty({ message: 'idToken không được để trống.' })
  idToken!: string;
}
