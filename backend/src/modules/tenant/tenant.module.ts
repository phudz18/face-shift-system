import { Module } from '@nestjs/common';
import { BranchController } from './branch.controller.js';
import { TenantController } from './tenant.controller.js';
import { TenantService } from './tenant.service.js';

@Module({
  controllers: [TenantController, BranchController],
  providers: [TenantService],
  exports: [TenantService],
})
export class TenantModule {}
