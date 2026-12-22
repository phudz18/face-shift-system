import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator.js';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/current-user.decorator.js';
import {
  FilterAvailabilityDto,
  RegisterAvailabilityDto,
} from './dto/register-availability.dto.js';
import { ShiftService, type AvailabilityView } from './shift.service.js';

@ApiTags('Shift - Đăng ký Lịch rảnh (Availabilities)')
@ApiBearerAuth()
@Controller('shifts/availabilities')
export class AvailabilityController {
  constructor(private readonly shiftService: ShiftService) {}

  @Post()
  @ApiOperation({
    summary: 'Nhân viên đăng ký lịch rảnh hàng tuần (kiểm tra Cut-off Gate của chi nhánh)',
  })
  register(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: RegisterAvailabilityDto,
  ): Promise<AvailabilityView[]> {
    return this.shiftService.registerAvailability(tenantId, user, dto);
  }

  @Get()
  @ApiOperation({
    summary: 'Xem lịch rảnh theo khoảng ngày (staff chỉ xem của bản thân)',
  })
  list(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: FilterAvailabilityDto,
  ): Promise<AvailabilityView[]> {
    return this.shiftService.listAvailabilities(tenantId, user, query);
  }

  @Delete(':availabilityId')
  @ApiOperation({ summary: 'Xóa khung lịch rảnh (trước giờ chốt Cut-off)' })
  remove(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('availabilityId', ParseUUIDPipe) availabilityId: string,
  ): Promise<null> {
    return this.shiftService.deleteAvailability(tenantId, user, availabilityId);
  }
}
