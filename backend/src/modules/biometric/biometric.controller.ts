import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { BranchRole, type BiometricConsent } from '@prisma/client';
import { KIOSK_KEY_HEADER } from '../../common/constants/system.constant.js';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator.js';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/current-user.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import {
  BiometricService,
  type BiometricEraseResult,
  type EmployeeBiometricStatusView,
  type VerifiedFaceMatch,
} from './biometric.service.js';
import {
  DeleteBiometricDto,
  EnrollFaceDto,
  GrantBiometricConsentDto,
} from './dto/enroll-face.dto.js';
import { VerifyFaceDto } from './dto/verify-face.dto.js';

@ApiTags('Biometric - Sinh trắc học Khuôn mặt (pgvector)')
@Controller('biometrics')
export class BiometricController {
  constructor(private readonly biometricService: BiometricService) {}

  @ApiBearerAuth()
  @Post('consents')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Xác nhận đồng thuận thu thập dữ liệu sinh trắc học (GDPR / NĐ 13)',
  })
  grantConsent(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: GrantBiometricConsentDto,
  ): Promise<BiometricConsent> {
    return this.biometricService.grantConsent(tenantId, user, dto);
  }

  @ApiBearerAuth()
  @Post('enroll')
  @Roles(BranchRole.owner, BranchRole.manager)
  @ApiOperation({
    summary:
      'Đăng ký mẫu vector khuôn mặt 512 chiều (chỉ owner/manager, chống trùng mặt & lệch góc)',
  })
  enroll(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: EnrollFaceDto,
  ): Promise<EmployeeBiometricStatusView> {
    return this.biometricService.enrollFace(tenantId, user, dto);
  }

  @ApiBearerAuth()
  @Get('employees/:employeeId')
  @ApiOperation({
    summary: 'Xem trạng thái đồng thuận và các góc mặt đã đăng ký của nhân sự',
  })
  getEmployeeStatus(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
  ): Promise<EmployeeBiometricStatusView> {
    return this.biometricService.getEmployeeBiometricStatus(
      tenantId,
      user,
      employeeId,
    );
  }

  @ApiBearerAuth()
  @Delete('employees/:employeeId')
  @ApiOperation({
    summary: 'Thu hồi đồng thuận & xóa vật lý toàn bộ mẫu mặt (ghi log GDPR)',
  })
  eraseEmployeeBiometrics(
    @CurrentTenant() tenantId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('employeeId', ParseUUIDPipe) employeeId: string,
    @Body() dto?: DeleteBiometricDto,
  ): Promise<BiometricEraseResult> {
    return this.biometricService.deleteEmployeeBiometrics(
      tenantId,
      user,
      employeeId,
      dto?.reason,
    );
  }

  @Public()
  @Post('verify-face')
  @HttpCode(HttpStatus.OK)
  @ApiHeader({
    name: 'X-Kiosk-Key',
    required: true,
    description: 'Khóa bí mật của thiết bị Kiosk (cấp khi ghép đôi)',
  })
  @ApiOperation({
    summary: 'Đối sánh khuôn mặt trực tiếp từ Kiosk bằng pgvector (<=>)',
  })
  verifyFace(
    @Body() dto: VerifyFaceDto,
    @Headers(KIOSK_KEY_HEADER) kioskApiKey?: string,
  ): Promise<VerifiedFaceMatch> {
    return this.biometricService.verifyFaceFromKiosk(dto, kioskApiKey);
  }
}
