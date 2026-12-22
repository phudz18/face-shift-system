import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BranchRole } from '@prisma/client';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { PaginatedResult } from '../../common/dto/api-response.dto.js';
import { PaginationDto } from '../../common/dto/pagination.dto.js';
import { AuditService, type AuditLogView } from './audit.service.js';
import { FilterAuditLogDto } from './dto/filter-audit-log.dto.js';

@ApiTags('Audit - Nhật ký Kiểm toán Hệ thống (Chỉ Owner)')
@ApiBearerAuth()
@Roles(BranchRole.owner)
@Controller('audit-logs')
export class AuditController {
  constructor(private readonly auditService: AuditService) {}

  @Get()
  @ApiOperation({
    summary:
      'Tra cứu và lọc nhật ký kiểm toán toàn doanh nghiệp (chỉ dành cho Owner)',
  })
  listAuditLogs(
    @CurrentTenant() tenantId: string,
    @Query() query: FilterAuditLogDto,
  ): Promise<PaginatedResult<AuditLogView>> {
    return this.auditService.listAuditLogs(tenantId, query);
  }

  @Get('targets/:targetTable/:targetId')
  @ApiOperation({
    summary:
      'Xem dòng thời gian toàn bộ lịch sử chỉnh sửa của 1 bản ghi cụ thể (nhân sự, phiếu lương, chi nhánh...)',
  })
  listTargetTimeline(
    @CurrentTenant() tenantId: string,
    @Param('targetTable') targetTable: string,
    @Param('targetId', ParseUUIDPipe) targetId: string,
    @Query() query: PaginationDto,
  ): Promise<PaginatedResult<AuditLogView>> {
    return this.auditService.listTargetTimeline(
      tenantId,
      targetTable,
      targetId,
      query,
    );
  }

  @Get(':auditLogId')
  @ApiOperation({
    summary: 'Xem chi tiết 1 bản ghi nhật ký kiểm toán kèm oldValues và newValues',
  })
  getAuditLogDetail(
    @CurrentTenant() tenantId: string,
    @Param('auditLogId', ParseUUIDPipe) auditLogId: string,
  ): Promise<AuditLogView> {
    return this.auditService.getAuditLogDetail(tenantId, auditLogId);
  }
}
