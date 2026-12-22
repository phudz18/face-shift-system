import { Module } from '@nestjs/common';
import { AttendanceModule } from '../attendance/attendance.module.js';
import { EmployeeModule } from '../employee/employee.module.js';
import { NotificationModule } from '../notification/notification.module.js';
import { ShiftModule } from '../shift/shift.module.js';
import { TenantModule } from '../tenant/tenant.module.js';
import { LeaveController } from './leave.controller.js';
import { LeaveService } from './leave.service.js';

@Module({
  imports: [
    TenantModule,
    EmployeeModule,
    ShiftModule,
    AttendanceModule,
    NotificationModule,
  ],
  controllers: [LeaveController],
  providers: [LeaveService],
  exports: [LeaveService],
})
export class LeaveModule {}
