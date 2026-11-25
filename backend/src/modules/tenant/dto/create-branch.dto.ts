import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsTimeZone,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

const trimUpperString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

export class BranchCoordinatesDto {
  @ApiProperty({ example: 10.7769, minimum: -90, maximum: 90 })
  @IsNumber({}, { message: 'latitude phải là số.' })
  @Min(-90)
  @Max(90)
  latitude!: number;

  @ApiProperty({ example: 106.7009, minimum: -180, maximum: 180 })
  @IsNumber({}, { message: 'longitude phải là số.' })
  @Min(-180)
  @Max(180)
  longitude!: number;
}

export class CreateBranchDto {
  @ApiProperty({ example: 'Chi nhánh Quận 1' })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty({ message: 'Tên chi nhánh không được để trống.' })
  @MaxLength(255)
  name!: string;

  @ApiProperty({ example: 'CN_Q1' })
  @Transform(trimUpperString)
  @IsString()
  @IsNotEmpty({ message: 'Mã chi nhánh không được để trống.' })
  @MaxLength(50)
  @Matches(/^[A-Z0-9_-]+$/, {
    message: 'Mã chi nhánh chỉ gồm chữ, số, gạch dưới hoặc gạch ngang.',
  })
  code!: string;

  @ApiPropertyOptional({ example: '123 Nguyễn Huệ, Quận 1, TP.HCM' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(500)
  address?: string;

  @ApiPropertyOptional({ example: 'Asia/Ho_Chi_Minh' })
  @IsOptional()
  @IsString()
  @IsTimeZone({ message: 'Múi giờ không hợp lệ (cần dạng IANA, ví dụ Asia/Ho_Chi_Minh).' })
  @MaxLength(50)
  timezone?: string;

  @ApiPropertyOptional({ example: 'VND' })
  @IsOptional()
  @Transform(trimUpperString)
  @IsString()
  @MinLength(3)
  @MaxLength(10)
  currency?: string;

  @ApiPropertyOptional({
    example: [0, 6],
    description: 'Ngày nghỉ cố định trong tuần (0 = Chủ nhật ... 6 = Thứ 7)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(7)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  weeklyOffDays?: number[];

  @ApiPropertyOptional({ type: () => BranchCoordinatesDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => BranchCoordinatesDto)
  coordinates?: BranchCoordinatesDto;

  @ApiPropertyOptional({
    example: 6,
    minimum: 0,
    maximum: 6,
    description: 'Ngày chốt nộp lịch rảnh trong tuần (0 = Chủ nhật ... 6 = Thứ 7)',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(6)
  availabilityCutoffDay?: number;

  @ApiPropertyOptional({ example: '18:00', description: 'Giờ chốt nộp lịch rảnh (HH:mm)' })
  @IsOptional()
  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, {
    message: 'availabilityCutoffTime phải có định dạng HH:mm.',
  })
  availabilityCutoffTime?: string;
}

export class UpdateBranchDto extends PartialType(CreateBranchDto) {}
