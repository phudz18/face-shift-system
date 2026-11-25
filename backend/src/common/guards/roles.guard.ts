import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { BranchRole } from '@prisma/client';
import { BusinessException, ErrorCode } from '../constants/error-codes.constant.js';
import {
  BRANCH_ID_HEADER,
  IS_PUBLIC_KEY,
  ROLES_KEY,
} from '../constants/system.constant.js';
import type { AuthenticatedRequest } from '../decorators/current-user.decorator.js';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      return true;
    }

    const requiredRoles = this.reflector.getAllAndOverride<BranchRole[]>(
      ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.user;

    if (!user?.branchRoles || user.branchRoles.length === 0) {
      throw new BusinessException(
        ErrorCode.ERR_FORBIDDEN_ROLE,
        'Bạn không có quyền thực hiện thao tác này.',
      );
    }

    // Company-wide Owner bypasses branch-level restrictions
    const isOwner = user.branchRoles.some(
      (assignment) => assignment.role === BranchRole.owner,
    );
    if (isOwner) {
      return true;
    }

    const scopedBranchId = this.extractBranchId(request);

    const hasPermission = user.branchRoles.some((assignment) => {
      if (!requiredRoles.includes(assignment.role)) {
        return false;
      }
      if (!scopedBranchId) {
        return true;
      }
      return (
        assignment.branchId === null || assignment.branchId === scopedBranchId
      );
    });

    if (!hasPermission) {
      throw new BusinessException(
        ErrorCode.ERR_FORBIDDEN_ROLE,
        'Bạn không có quyền truy cập tài nguyên của chi nhánh này.',
      );
    }

    return true;
  }

  private extractBranchId(request: AuthenticatedRequest): string | undefined {
    const paramBranchId = request.params?.branchId;
    if (typeof paramBranchId === 'string' && paramBranchId.length > 0) {
      return paramBranchId;
    }

    const queryBranchId = request.query?.branchId;
    if (typeof queryBranchId === 'string' && queryBranchId.length > 0) {
      return queryBranchId;
    }

    const body = request.body as Record<string, unknown> | undefined;
    if (body && typeof body.branchId === 'string' && body.branchId.length > 0) {
      return body.branchId;
    }

    const headerBranchId = request.header(BRANCH_ID_HEADER)?.trim();
    return headerBranchId && headerBranchId.length > 0
      ? headerBranchId
      : undefined;
  }
}
