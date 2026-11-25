import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { BusinessException, ErrorCode } from '../constants/error-codes.constant.js';
import { IS_PUBLIC_KEY } from '../constants/system.constant.js';
import { TenantContext } from '../context/tenant-context.js';
import type { AuthenticatedRequest } from '../decorators/current-user.decorator.js';

@Injectable()
export class TenantGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.user;

    if (!user?.tenantId) {
      throw new BusinessException(
        ErrorCode.ERR_TENANT_NOT_FOUND,
        'Không xác định được tổ chức (tenant) hợp lệ cho phiên làm việc này.',
      );
    }

    TenantContext.set({
      tenantId: user.tenantId,
      userId: user.userId,
    });

    return true;
  }
}
