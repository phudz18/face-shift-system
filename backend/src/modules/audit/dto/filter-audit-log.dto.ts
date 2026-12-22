import { ApiPropertyOptional } from '@nestjs/swagger';
import { AuditAction } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';
import { PaginationDto } from '../../../common/dto/pagination.dto.js';

export const AUDIT_TABLES = {
  TENANT_SETTINGS: 'tenant_settings',
  BRANCHES: 'branches',
  DEPARTMENTS: 'departments',
  HOLIDAYS: 'holidays',
  EMPLOYEES: 'employees',
  EMPLOYEE_COMPENSATIONS: 'employee_compensation_history',
  USERS: 'users',
  KIOSKS: 'kiosks',
  SHIFT_TEMPLATES: 'shift_templates',
  DAILY_SUMMARIES: 'daily_attendance_summaries',
  ATTENDANCE_PERIOD_LOCKS: 'attendance_period_locks',
  LEAVE_BALANCES: 'employee_leave_balances',
  LEAVE_REQUESTS: 'leave_requests',
  PAYROLL_POLICIES: 'payroll_policies',
  PAYROLL_RECORDS: 'payroll_records',
} as const;

export type AuditTargetTable =
  (typeof AUDIT_TABLES)[keyof typeof AUDIT_TABLES];

export class FilterAuditLogDto extends PaginationDto {
  @ApiPropertyOptional({
    description: 'Lọc theo UUID tài khoản User thực hiện thao tác',
  })
  @IsOptional()
  @IsUUID('4', { message: 'actorId phải là UUID hợp lệ.' })
  actorId?: string;

  @ApiPropertyOptional({
    example: 'payroll_records',
    description: 'Lọc theo tên bảng vật lý bị tác động',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsString()
  @MaxLength(100)
  targetTable?: string;

  @ApiPropertyOptional({
    description: 'Lọc theo UUID của bản ghi bị tác động',
  })
  @IsOptional()
  @IsUUID('4', { message: 'targetId phải là UUID hợp lệ.' })
  targetId?: string;

  @ApiPropertyOptional({ enum: AuditAction })
  @IsOptional()
  @IsEnum(AuditAction, {
    message: 'action chỉ được thuộc: CREATE, UPDATE, DELETE.',
  })
  action?: AuditAction;

  @ApiPropertyOptional({
    example: '2026-12-01',
    description: 'Từ ngày YYYY-MM-DD',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'startDate phải có định dạng YYYY-MM-DD.',
  })
  startDate?: string;

  @ApiPropertyOptional({
    example: '2026-12-31',
    description: 'Đến ngày YYYY-MM-DD',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'endDate phải có định dạng YYYY-MM-DD.',
  })
  endDate?: string;
}
