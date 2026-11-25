import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { BRANCH_ID_HEADER } from '../constants/system.constant.js';
import { TenantContext } from '../context/tenant-context.js';
import type { AuthenticatedRequest } from '../decorators/current-user.decorator.js';

@Injectable()
export class TenantInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.user;
    const headerBranchId = request.header(BRANCH_ID_HEADER)?.trim();

    if (user) {
      TenantContext.set({
        tenantId: user.tenantId,
        userId: user.userId,
        branchId: headerBranchId || undefined,
      });
    } else if (headerBranchId) {
      TenantContext.set({ branchId: headerBranchId });
    }

    return next.handle();
  }
}
