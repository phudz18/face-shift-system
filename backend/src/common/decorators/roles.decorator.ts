import { SetMetadata } from '@nestjs/common';
import type { BranchRole } from '@prisma/client';
import { ROLES_KEY } from '../constants/system.constant.js';

export const Roles = (
  ...roles: BranchRole[]
): MethodDecorator & ClassDecorator => SetMetadata(ROLES_KEY, roles);
