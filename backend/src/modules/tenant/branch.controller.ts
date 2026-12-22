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
import { BranchRole, type Branch, type Department } from '@prisma/client';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import type { PaginatedResult } from '../../common/dto/api-response.dto.js';
import { PaginationDto } from '../../common/dto/pagination.dto.js';
import { CreateBranchDto, UpdateBranchDto } from './dto/create-branch.dto.js';
import {
  CreateDepartmentDto,
  UpdateDepartmentDto,
} from './dto/create-department.dto.js';
import {
  TenantService,
  type BranchWithDepartments,
} from './tenant.service.js';

@ApiTags('Tenant - Chi nhánh & Phòng ban')
@ApiBearerAuth()
@Controller('branches')
export class BranchController {
  constructor(private readonly tenantService: TenantService) {}

  @Get()
  @ApiOperation({ summary: 'Danh sách chi nhánh (phân trang, tìm kiếm)' })
  list(
    @CurrentTenant() tenantId: string,
    @Query() query: PaginationDto,
  ): Promise<PaginatedResult<Branch & { departmentCount: number }>> {
    return this.tenantService.listBranches(tenantId, query);
  }

  @Post()
  @Roles(BranchRole.owner)
  @ApiOperation({ summary: 'Tạo chi nhánh mới (chỉ owner)' })
  create(
    @CurrentTenant() tenantId: string,
    @Body() dto: CreateBranchDto,
  ): Promise<Branch> {
    return this.tenantService.createBranch(tenantId, dto);
  }

  @Get(':branchId')
  @ApiOperation({ summary: 'Chi tiết chi nhánh kèm danh sách phòng ban' })
  detail(
    @CurrentTenant() tenantId: string,
    @Param('branchId', ParseUUIDPipe) branchId: string,
  ): Promise<BranchWithDepartments> {
    return this.tenantService.getBranch(tenantId, branchId);
  }

  @Patch(':branchId')
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({ summary: 'Cập nhật chi nhánh và giờ chốt lịch rảnh' })
  update(
    @CurrentTenant() tenantId: string,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Body() dto: UpdateBranchDto,
  ): Promise<Branch> {
    return this.tenantService.updateBranch(tenantId, branchId, dto);
  }

  @Delete(':branchId')
  @Roles(BranchRole.owner)
  @ApiOperation({ summary: 'Đóng cửa chi nhánh (xóa mềm, chỉ owner)' })
  remove(
    @CurrentTenant() tenantId: string,
    @Param('branchId', ParseUUIDPipe) branchId: string,
  ): Promise<null> {
    return this.tenantService.deleteBranch(tenantId, branchId);
  }

  @Get(':branchId/departments')
  @ApiOperation({ summary: 'Danh sách phòng ban của chi nhánh' })
  listDepartments(
    @CurrentTenant() tenantId: string,
    @Param('branchId', ParseUUIDPipe) branchId: string,
  ): Promise<Department[]> {
    return this.tenantService.listDepartments(tenantId, branchId);
  }

  @Post(':branchId/departments')
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({ summary: 'Tạo phòng ban trong chi nhánh' })
  createDepartment(
    @CurrentTenant() tenantId: string,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Body() dto: CreateDepartmentDto,
  ): Promise<Department> {
    return this.tenantService.createDepartment(tenantId, branchId, dto);
  }

  @Patch(':branchId/departments/:departmentId')
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({ summary: 'Cập nhật tên hoặc mã phòng ban trong chi nhánh' })
  updateDepartment(
    @CurrentTenant() tenantId: string,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('departmentId', ParseUUIDPipe) departmentId: string,
    @Body() dto: UpdateDepartmentDto,
  ): Promise<Department> {
    return this.tenantService.updateDepartment(
      tenantId,
      branchId,
      departmentId,
      dto,
    );
  }

  @Delete(':branchId/departments/:departmentId')
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({
    summary: 'Xóa phòng ban trống (chưa có nhân sự trực thuộc) khỏi chi nhánh',
  })
  deleteDepartment(
    @CurrentTenant() tenantId: string,
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('departmentId', ParseUUIDPipe) departmentId: string,
  ): Promise<null> {
    return this.tenantService.deleteDepartment(
      tenantId,
      branchId,
      departmentId,
    );
  }
}
