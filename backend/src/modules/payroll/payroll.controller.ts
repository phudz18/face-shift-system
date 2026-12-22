import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BranchRole } from '@prisma/client';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator.js';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/current-user.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { PaginatedResult } from '../../common/dto/api-response.dto.js';
import { AddPayrollLineItemDto } from './dto/add-line-item.dto.js';
import {
  CreatePayrollPolicyDto,
  FilterPayrollRecordDto,
  GeneratePayrollDto,
  PayrollPeriodActionDto,
  ReviewPayrollPeriodDto,
} from './dto/generate-payroll.dto.js';
import {
  PayrollService,
  type GeneratePayrollResultView,
  type PayrollPeriodTransitionResult,
  type PayrollPoliciesOverview,
  type PayrollPolicyView,
  type PayrollRecordDetailView,
  type PayrollRecordView,
} from './payroll.service.js';

@ApiTags('Payroll - Tính lương, Phiếu lương & Khóa sổ Tài chính')
@ApiBearerAuth()
@Controller('payroll')
export class PayrollController {
  constructor(private readonly payrollService: PayrollService) {}

  @Get('policies')
  @Roles(BranchRole.owner, BranchRole.accountant)
  @ApiOperation({
    summary:
      'Xem tham số chính sách tính lương đang áp dụng và lịch sử cấu hình',
  })
  listPolicies(
    @CurrentTenant() tenantId: string,
  ): Promise<PayrollPoliciesOverview> {
    return this.payrollService.listPolicies(tenantId);
  }

  @Post('policies')
  @Roles(BranchRole.owner)
  @ApiOperation({
    summary:
      'Thiết lập tham số chính sách tính lương mới theo ngày hiệu lực (chỉ Owner)',
  })
  createPolicy(
    @CurrentTenant() tenantId: string,
    @Body() dto: CreatePayrollPolicyDto,
  ): Promise<PayrollPolicyView> {
    return this.payrollService.createPolicy(tenantId, dto);
  }

  @Post('generate')
  @Roles(BranchRole.owner, BranchRole.accountant)
  @ApiOperation({
    summary:
      'Chạy tính / tính lại bảng lương nháp theo chi nhánh và kỳ YYYY-MM (hỗ trợ giữ khoản mục thủ công)',
  })
  generatePayroll(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: GeneratePayrollDto,
  ): Promise<GeneratePayrollResultView> {
    return this.payrollService.generatePayroll(tenantId, user, dto);
  }

  @Get('records')
  @ApiOperation({
    summary:
      'Danh sách phiếu lương theo kỳ (Owner/Accountant xem chi nhánh; nhân sự xem phiếu cá nhân đã reviewed/locked)',
  })
  listRecords(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: FilterPayrollRecordDto,
  ): Promise<PaginatedResult<PayrollRecordView>> {
    return this.payrollService.listPayrollRecords(tenantId, user, query);
  }

  @Get('records/:recordId')
  @ApiOperation({
    summary: 'Chi tiết phiếu lương kèm toàn bộ các dòng khoản mục thu nhập / khấu trừ',
  })
  getRecordDetail(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('recordId', ParseUUIDPipe) recordId: string,
  ): Promise<PayrollRecordDetailView> {
    return this.payrollService.getPayrollRecordDetail(tenantId, user, recordId);
  }

  @Post('records/:recordId/line-items')
  @Roles(BranchRole.owner, BranchRole.accountant)
  @ApiOperation({
    summary:
      'Thêm khoản mục lương thủ công (thưởng, phụ cấp, tip, hoa hồng, phạt) vào bản nháp',
  })
  addManualLineItem(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('recordId', ParseUUIDPipe) recordId: string,
    @Body() dto: AddPayrollLineItemDto,
  ): Promise<PayrollRecordDetailView> {
    return this.payrollService.addManualLineItem(tenantId, user, recordId, dto);
  }

  @Delete('records/:recordId/line-items/:itemId')
  @Roles(BranchRole.owner, BranchRole.accountant)
  @ApiOperation({
    summary: 'Xóa khoản mục lương thủ công khỏi bản nháp và tính lại thực lĩnh',
  })
  removeManualLineItem(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('recordId', ParseUUIDPipe) recordId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ): Promise<PayrollRecordDetailView> {
    return this.payrollService.removeManualLineItem(
      tenantId,
      user,
      recordId,
      itemId,
    );
  }

  @Patch('submit-review')
  @Roles(BranchRole.owner, BranchRole.accountant)
  @ApiOperation({
    summary:
      'Kế toán gửi trình duyệt bảng lương kỳ của chi nhánh (draft -> pending_review)',
  })
  submitForReview(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: PayrollPeriodActionDto,
  ): Promise<PayrollPeriodTransitionResult> {
    return this.payrollService.submitPeriodForReview(tenantId, user, dto);
  }

  @Patch('review')
  @Roles(BranchRole.owner)
  @ApiOperation({
    summary:
      'Chủ sở hữu phê duyệt (reviewed) hoặc trả về sửa lại (draft) bảng lương kỳ',
  })
  reviewPeriod(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ReviewPayrollPeriodDto,
  ): Promise<PayrollPeriodTransitionResult> {
    return this.payrollService.reviewPeriod(tenantId, user, dto);
  }

  @Patch('lock')
  @Roles(BranchRole.owner)
  @ApiOperation({
    summary:
      'Chủ sở hữu chốt khóa cứng vĩnh viễn bảng lương, kỳ công và đơn nghỉ phép (reviewed -> locked)',
  })
  lockPeriod(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: PayrollPeriodActionDto,
  ): Promise<PayrollPeriodTransitionResult> {
    return this.payrollService.lockPeriod(tenantId, user, dto);
  }
}
