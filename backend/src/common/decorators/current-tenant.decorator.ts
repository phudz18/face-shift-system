import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { TenantContext } from '../context/tenant-context.js';
import type { AuthenticatedRequest } from './current-user.decorator.js';

/**
 * Extracts tenantId exclusively from authenticated token context (never body/query)
 * to preserve strict multi-tenant isolation.
 */
export const CurrentTenant = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string | undefined => {
    const request = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    return request.user?.tenantId ?? TenantContext.getTenantId();
  },
);
