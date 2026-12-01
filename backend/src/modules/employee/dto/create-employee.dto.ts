import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { BranchRole, EmployeeStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

const trimUpperString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

const trimLowerString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

export const EMPLOYEE_GENDERS = ['male', 'female', 'other'] as const;
export type EmployeeGender = (typeof EMPLOYEE_GENDERS)[number];

export class EmployeeRoleInputDto {
  @ApiPropertyOptional({
    nullable: true,
    example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    description: 'ID chi nhánh (bắt buộc null đối với role owner)',
  })
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsUUID('4', { message: 'branchId trong roles phải là UUID hợp lệ.' })
  branchId?: string | null;

  @ApiProperty({ enum: BranchRole, example: BranchRole.staff })
  @IsEnum(BranchRole, { message: 'Vai trò phân quyền không hợp lệ.' })
  role!: BranchRole;
}

export class EmployeeAccountDto {
  @ApiProperty({ example: 'thungan@faceshift.vn' })
  @Transform(trimLowerString)
  @IsEmail({}, { message: 'Email tài khoản không hợp lệ.' })
  @MaxLength(255)
  email!: string;

  @ApiPropertyOptional({
    example: 'TamThoi@123',
    description: 'Mật khẩu khởi tạo (nếu bỏ trống tài khoản chỉ đăng nhập qua Google)',
  })
  @IsOptional()
  @IsString()
  @MinLength(8, { message: 'Mật khẩu phải có ít nhất 8 ký tự.' })
  @MaxLength(128, { message: 'Mật khẩu không vượt quá 128 ký tự.' })
  password?: string;

  @ApiProperty({ type: () => [EmployeeRoleInputDto] })
  @IsArray()
  @ArrayMinSize(1, { message: 'Phải gán ít nhất 1 vai trò cho tài khoản.' })
  @ValidateNested({ each: true })
  @Type(() => EmployeeRoleInputDto)
  roles!: EmployeeRoleInputDto[];
}

export class UpdateEmployeeAccountDto {
  @ApiPropertyOptional({ example: 'MatKhauMoi@123' })
  @IsOptional()
  @IsString()
  @MinLength(8, { message: 'Mật khẩu mới phải có ít nhất 8 ký tự.' })
  @MaxLength(128, { message: 'Mật khẩu mới không vượt quá 128 ký tự.' })
  password?: string;

  @ApiPropertyOptional({ type: () => [EmployeeRoleInputDto] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1, { message: 'Danh sách vai trò phải có ít nhất 1 phần tử.' })
  @ValidateNested({ each: true })
  @Type(() => EmployeeRoleInputDto)
  roles?: EmployeeRoleInputDto[];
}

export class CreateEmployeeDto {
  @ApiProperty({ example: 'NV003' })
  @Transform(trimUpperString)
  @IsString()
  @IsNotEmpty({ message: 'Mã nhân viên không được để trống.' })
  @MaxLength(50)
  @Matches(/^[A-Z0-9_-]+$/, {
    message: 'Mã nhân viên chỉ gồm chữ, số, gạch dưới hoặc gạch ngang.',
  })
  employeeCode!: string;

  @ApiProperty({ example: 'Lê Thu Ngân' })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty({ message: 'Họ tên nhân viên không được để trống.' })
  @MaxLength(255)
  fullName!: string;

  @ApiProperty({ example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890' })
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId!: string;

  @ApiPropertyOptional({ example: 'b2c3d4e5-f6a7-8901-bcde-f12345678901' })
  @IsOptional()
  @IsUUID('4', { message: 'departmentId phải là UUID hợp lệ.' })
  departmentId?: string;

  @ApiPropertyOptional({ enum: EMPLOYEE_GENDERS, example: 'female' })
  @IsOptional()
  @IsIn(EMPLOYEE_GENDERS, { message: 'gender phải là male, female hoặc other.' })
  gender?: EmployeeGender;

  @ApiPropertyOptional({ example: '2000-05-20' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'dob phải có định dạng YYYY-MM-DD.',
  })
  dob?: string;

  @ApiPropertyOptional({ example: '0901000003' })
  @IsOptional()
  @Transform(trimString)
  @Matches(/^\+?[0-9]{7,20}$/, {
    message: 'Số điện thoại không hợp lệ.',
  })
  @MaxLength(20)
  phone?: string;

  @ApiProperty({ example: '2026-12-01' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'employmentStartDate phải có định dạng YYYY-MM-DD.',
  })
  employmentStartDate!: string;

  @ApiPropertyOptional({
    enum: [EmployeeStatus.probation, EmployeeStatus.active],
    default: EmployeeStatus.probation,
  })
  @IsOptional()
  @IsIn([EmployeeStatus.probation, EmployeeStatus.active], {
    message: 'Khi tạo mới chỉ chấp nhận trạng thái probation hoặc active.',
  })
  status?: EmployeeStatus;

  @ApiPropertyOptional({ type: () => EmployeeAccountDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => EmployeeAccountDto)
  account?: EmployeeAccountDto;
}

export class UpdateEmployeeDto {
  @ApiPropertyOptional({ example: 'NV003' })
  @IsOptional()
  @Transform(trimUpperString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  @Matches(/^[A-Z0-9_-]+$/, {
    message: 'Mã nhân viên chỉ gồm chữ, số, gạch dưới hoặc gạch ngang.',
  })
  employeeCode?: string;

  @ApiPropertyOptional({ example: 'Lê Thu Ngân' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  fullName?: string;

  @ApiPropertyOptional({
    nullable: true,
    description: 'UUID phòng ban hoặc null để gỡ khỏi phòng ban',
  })
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsUUID('4', { message: 'departmentId phải là UUID hợp lệ.' })
  departmentId?: string | null;

  @ApiPropertyOptional({ nullable: true, enum: EMPLOYEE_GENDERS })
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsIn(EMPLOYEE_GENDERS, { message: 'gender phải là male, female hoặc other.' })
  gender?: EmployeeGender | null;

  @ApiPropertyOptional({ nullable: true, example: '2000-05-20' })
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'dob phải có định dạng YYYY-MM-DD.',
  })
  dob?: string | null;

  @ApiPropertyOptional({ nullable: true, example: '0901000003' })
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @Transform(trimString)
  @Matches(/^\+?[0-9]{7,20}$/, {
    message: 'Số điện thoại không hợp lệ.',
  })
  @MaxLength(20)
  phone?: string | null;

  @ApiPropertyOptional({ example: '2026-12-01' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'employmentStartDate phải có định dạng YYYY-MM-DD.',
  })
  employmentStartDate?: string;
}

export class ChangeEmployeeStatusDto {
  @ApiProperty({ enum: EmployeeStatus, example: EmployeeStatus.active })
  @IsEnum(EmployeeStatus, { message: 'Trạng thái nhân sự không hợp lệ.' })
  status!: EmployeeStatus;

  @ApiPropertyOptional({
    example: '2026-12-31',
    description: 'Ngày nghỉ việc chính thức (bắt buộc khi status = terminated)',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'terminationDate phải có định dạng YYYY-MM-DD.',
  })
  terminationDate?: string;
}

export class TransferEmployeeDto {
  @ApiProperty({
    example: 'c3d4e5f6-a7b8-9012-cdef-123456789012',
    description: 'ID chi nhánh đích cần điều chuyển tới',
  })
  @IsUUID('4', { message: 'toBranchId phải là UUID hợp lệ.' })
  toBranchId!: string;

  @ApiPropertyOptional({
    nullable: true,
    description: 'ID phòng ban tại chi nhánh mới (tùy chọn)',
  })
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsUUID('4', { message: 'departmentId phải là UUID hợp lệ.' })
  departmentId?: string | null;

  @ApiProperty({
    example: '2027-01-01',
    description: 'Ngày bắt đầu làm việc tại chi nhánh mới (YYYY-MM-DD)',
  })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'effectiveDate phải có định dạng YYYY-MM-DD.',
  })
  effectiveDate!: string;
}
