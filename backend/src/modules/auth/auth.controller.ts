import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator.js';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/current-user.decorator.js';
import { Public } from '../../common/decorators/public.decorator.js';
import {
  AuthService,
  type AuthMeProfile,
  type AuthRequestMeta,
  type AuthTokenResponse,
} from './auth.service.js';
import { ChangePasswordDto } from './dto/change-password.dto.js';
import { GoogleLoginDto } from './dto/google-login.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { RefreshTokenDto } from './dto/refresh-token.dto.js';

@ApiTags('Auth - Xác thực & Điều hành phiên')
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Đăng nhập bằng Email và Mật khẩu' })
  @ApiResponse({ status: 200, description: 'Đăng nhập thành công' })
  @ApiResponse({ status: 401, description: 'Sai email hoặc mật khẩu' })
  @ApiResponse({ status: 429, description: 'Tài khoản bị khóa tạm thời do nhập sai quá 5 lần' })
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
  ): Promise<AuthTokenResponse> {
    return this.authService.login(dto, this.extractMeta(req));
  }

  @Public()
  @Post('google')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Đăng nhập bằng Google ID Token (chỉ dành cho tài khoản đã cấp sẵn)',
  })
  @ApiResponse({ status: 200, description: 'Đăng nhập Google thành công' })
  @ApiResponse({ status: 401, description: 'ID Token không hợp lệ hoặc tài khoản chưa được cấp quyền' })
  async googleLogin(
    @Body() dto: GoogleLoginDto,
    @Req() req: Request,
  ): Promise<AuthTokenResponse> {
    return this.authService.googleLogin(dto, this.extractMeta(req));
  }

  @Public()
  @Post('refresh-token')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Làm mới bộ đôi Access Token & Refresh Token (Token Rotation)',
  })
  @ApiResponse({ status: 200, description: 'Làm mới Token thành công' })
  @ApiResponse({
    status: 401,
    description: 'Refresh Token hết hạn, không hợp lệ hoặc phát hiện tái sử dụng Token',
  })
  async refreshToken(
    @Body() dto: RefreshTokenDto,
    @Req() req: Request,
  ): Promise<AuthTokenResponse> {
    return this.authService.refreshToken(dto, this.extractMeta(req));
  }

  @ApiBearerAuth()
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Đăng xuất và thu hồi phiên hiện tại' })
  @ApiResponse({ status: 200, description: 'Đăng xuất thành công' })
  async logout(@CurrentUser() user: AuthenticatedUser): Promise<null> {
    return this.authService.logout(user.userId, user.sessionId);
  }

  @ApiBearerAuth()
  @Get('me')
  @ApiOperation({
    summary:
      'Lấy thông tin hồ sơ tài khoản đang đăng nhập kèm thông tin nhân sự & quyền chi nhánh',
  })
  async getMe(
    @CurrentUser() user: AuthenticatedUser,
    @CurrentTenant() tenantId: string,
  ): Promise<AuthMeProfile> {
    return this.authService.getMe(user.userId, tenantId);
  }

  @ApiBearerAuth()
  @Patch('change-password')
  @ApiOperation({
    summary:
      'Tự thay đổi mật khẩu tài khoản cá nhân (thu hồi phiên trên các thiết bị khác & cấp cặp Token mới)',
  })
  async changePassword(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ChangePasswordDto,
    @Req() req: Request,
  ): Promise<AuthTokenResponse> {
    return this.authService.changePassword(user, dto, this.extractMeta(req));
  }

  private extractMeta(req: Request): AuthRequestMeta {
    const forwardedFor = req.headers['x-forwarded-for'];
    const ipAddress =
      typeof forwardedFor === 'string'
        ? forwardedFor.split(',')[0]?.trim()
        : req.ip;
    const userAgent = req.headers['user-agent'];

    return {
      ipAddress: ipAddress || 'unknown',
      userAgent: typeof userAgent === 'string' ? userAgent : 'unknown',
    };
  }
}
