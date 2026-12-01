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
import {
  ChangeEmployeeStatusDto,
  CreateEmployeeDto,
  EmployeeAccountDto,
  TransferEmployeeDto,
  UpdateEmployeeAccountDto,
  UpdateEmployeeDto,
} from './dto/create-employee.dto.js';
import { FilterEmployeeDto } from './dto/filter-employee.dto.js';
import { UpdateCompensationDto } from './dto/update-compensation.dto.js';
import {
  EmployeeService,
  type CompensationHistoryResponse,
  type CompensationView,
  type EmployeeDetailView,
  type EmployeeSummaryView,
} from './employee.service.js';

@ApiTags('Employee - Hồ sơ Nhân sự')
@ApiBearerAuth()
@Controller('employees')
export class EmployeeController {
  constructor(private readonly employeeService: EmployeeService) {}

  @Get()
  @Roles(BranchRole.owner, BranchRole.manager, BranchRole.accountant)
  @ApiOperation({
    summary: 'Danh sách nhân viên (lọc theo chi nhánh, phòng ban, trạng thái, phân trang)',
  })
  list(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: FilterEmployeeDto,
  ): Promise<PaginatedResult<EmployeeSummaryView>> {
    return this.employeeService.listEmployees(tenantId, user, query);
  }

  @Post()
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({
    summary: 'Tạo hồ sơ nhân sự mới (tùy chọn cấp kèm tài khoản đăng nhập)',
  })
  create(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateEmployeeDto,
  ): Promise<EmployeeDetailView> {
    return this.employeeService.createEmployee(tenantId, user, dto);
  }

  @Get(':employeeId')
  @ApiOperation({
    summary: 'Xem chi tiết hồ sơ nhân sự (nhân viên thường chỉ xem được bản thân)',
  })
  detail(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
  ): Promise<EmployeeDetailView> {
    return this.employeeService.getEmployeeDetail(tenantId, user, employeeId);
  }

  @Patch(':employeeId')
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({ summary: 'Cập nhật thông tin cá nhân và phòng ban của nhân sự' })
  update(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @Body() dto: UpdateEmployeeDto,
  ): Promise<EmployeeDetailView> {
    return this.employeeService.updateEmployee(
      tenantId,
      user,
      employeeId,
      dto,
    );
  }

  @Patch(':employeeId/status')
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({
    summary: 'Chuyển trạng thái nhân sự (active / suspended / terminated) và tự thu hồi phiên',
  })
  changeStatus(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @Body() dto: ChangeEmployeeStatusDto,
  ): Promise<EmployeeDetailView> {
    return this.employeeService.changeStatus(tenantId, user, employeeId, dto);
  }

  @Get(':employeeId/compensations')
  @ApiOperation({
    summary: 'Xem lịch sử lương & hợp đồng (chỉ owner, accountant hoặc bản thân)',
  })
  listCompensations(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
  ): Promise<CompensationHistoryResponse> {
    return this.employeeService.listCompensations(tenantId, user, employeeId);
  }

  @Post(':employeeId/compensations')
  @Roles(BranchRole.owner, BranchRole.accountant)
  @ApiOperation({
    summary: 'Cập nhật mức lương / hợp đồng mới (đóng bản ghi cũ, lưu lịch sử bất biến)',
  })
  addCompensation(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @Body() dto: UpdateCompensationDto,
  ): Promise<CompensationView> {
    return this.employeeService.addCompensation(
      tenantId,
      user,
      employeeId,
      dto,
    );
  }

  @Post(':employeeId/account')
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({ summary: 'Cấp tài khoản đăng nhập cho nhân sự chưa có tài khoản' })
  createAccount(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @Body() dto: EmployeeAccountDto,
  ): Promise<EmployeeDetailView> {
    return this.employeeService.createAccount(tenantId, user, employeeId, dto);
  }

  @Patch(':employeeId/account')
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({
    summary: 'Cập nhật vai trò chi nhánh hoặc đặt lại mật khẩu (tự thu hồi phiên cũ)',
  })
  updateAccount(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @Body() dto: UpdateEmployeeAccountDto,
  ): Promise<EmployeeDetailView> {
    return this.employeeService.updateAccount(tenantId, user, employeeId, dto);
  }

  @Patch(':employeeId/transfer')
  @Roles(BranchRole.owner)
  @ApiOperation({ summary: 'Điều chuyển nhân sự sang chi nhánh khác (chỉ owner)' })
  transfer(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @Body() dto: TransferEmployeeDto,
  ): Promise<EmployeeDetailView> {
    return this.employeeService.transferBranch(tenantId, user, employeeId, dto);
  }

  @Delete(':employeeId')
  @Roles(BranchRole.owner)
  @ApiOperation({
    summary: 'Lưu trữ (xóa mềm) hồ sơ nhân sự đã nghỉ việc (chỉ owner)',
  })
  archive(
    @CurrentTenant() tenantId: string,
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
  ): Promise<null> {
    return this.employeeService.archiveEmployee(tenantId, employeeId);
  }
}
