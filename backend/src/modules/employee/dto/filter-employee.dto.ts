import { ApiPropertyOptional } from '@nestjs/swagger';
import { EmployeeStatus } from '@prisma/client';
import { IsEnum, IsOptional, IsUUID } from 'class-validator';
import { PaginationDto } from '../../../common/dto/pagination.dto.js';

export class FilterEmployeeDto extends PaginationDto {
  @ApiPropertyOptional({
    description: 'Lọc theo ID chi nhánh',
    example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
  })
  @IsOptional()
  @IsUUID('4', { message: 'branchId phải là UUID hợp lệ.' })
  branchId?: string;

  @ApiPropertyOptional({
    description: 'Lọc theo ID phòng ban',
    example: 'b2c3d4e5-f6a7-8901-bcde-f12345678901',
  })
  @IsOptional()
  @IsUUID('4', { message: 'departmentId phải là UUID hợp lệ.' })
  departmentId?: string;

  @ApiPropertyOptional({
    enum: EmployeeStatus,
    description: 'Lọc theo trạng thái làm việc của nhân sự',
  })
  @IsOptional()
  @IsEnum(EmployeeStatus, { message: 'Trạng thái nhân sự không hợp lệ.' })
  status?: EmployeeStatus;
}
