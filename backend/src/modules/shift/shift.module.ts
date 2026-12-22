import { Module } from '@nestjs/common';
import { EmployeeModule } from '../employee/employee.module.js';
import { NotificationModule } from '../notification/notification.module.js';
import { TenantModule } from '../tenant/tenant.module.js';
import { AvailabilityController } from './availability.controller.js';
import { BranchSupportController } from './branch-support.controller.js';
import { ShiftScheduleController } from './shift-schedule.controller.js';
import { ShiftSwapController } from './shift-swap.controller.js';
import { ShiftTemplateController } from './shift-template.controller.js';
import { ShiftService } from './shift.service.js';

@Module({
  imports: [TenantModule, EmployeeModule, NotificationModule],
  controllers: [
    ShiftTemplateController,
    AvailabilityController,
    ShiftSwapController,
    BranchSupportController,
    ShiftScheduleController,
  ],
  providers: [ShiftService],
  exports: [ShiftService],
})
export class ShiftModule {}
