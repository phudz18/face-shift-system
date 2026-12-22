import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

export class CreateDepartmentDto {
  @ApiProperty({ example: 'Bộ phận Thu ngân' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty({ message: 'Tên phòng ban không được để trống.' })
  @MaxLength(255)
  name!: string;

  @ApiProperty({ example: 'CASHIER' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @IsNotEmpty({ message: 'Mã phòng ban không được để trống.' })
  @MaxLength(50)
  @Matches(/^[A-Z0-9_-]+$/, {
    message: 'Mã phòng ban chỉ gồm chữ, số, gạch dưới hoặc gạch ngang.',
  })
  code!: string;
}

export class UpdateDepartmentDto {
  @ApiPropertyOptional({ example: 'Bộ phận Thu ngân & CSKH' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty({ message: 'Tên phòng ban không được để trống.' })
  @MaxLength(255)
  name?: string;

  @ApiPropertyOptional({ example: 'CASHIER_CS' })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @IsNotEmpty({ message: 'Mã phòng ban không được để trống.' })
  @MaxLength(50)
  @Matches(/^[A-Z0-9_-]+$/, {
    message: 'Mã phòng ban chỉ gồm chữ, số, gạch dưới hoặc gạch ngang.',
  })
  code?: string;
}
