import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { BranchRole } from '@prisma/client';
import type { Request } from 'express';

export interface BranchRoleAssignment {
  branchId: string | null;
  role: BranchRole;
}

export interface AuthenticatedUser {
  userId: string;
  tenantId: string;
  employeeId: string | null;
  email: string;
  authVersion: number;
  branchRoles: BranchRoleAssignment[];
  sessionId?: string;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
  correlationId?: string;
}

export const CurrentUser = createParamDecorator(
  (
    data: keyof AuthenticatedUser | undefined,
    ctx: ExecutionContext,
  ): AuthenticatedUser | AuthenticatedUser[keyof AuthenticatedUser] | undefined => {
    const request = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.user;
    if (!user) {
      return undefined;
    }
    return data ? user[data] : user;
  },
);
