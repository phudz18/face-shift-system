import { Module } from '@nestjs/common';
import { AttendanceModule } from '../attendance/attendance.module.js';
import { EmployeeModule } from '../employee/employee.module.js';
import { LeaveModule } from '../leave/leave.module.js';
import { NotificationModule } from '../notification/notification.module.js';
import { TenantModule } from '../tenant/tenant.module.js';
import { PayrollController } from './payroll.controller.js';
import { PayrollProcessor, PayrollService } from './payroll.service.js';

@Module({
  imports: [
    TenantModule,
    EmployeeModule,
    AttendanceModule,
    LeaveModule,
    NotificationModule,
  ],
  controllers: [PayrollController],
  providers: [PayrollService, PayrollProcessor],
  exports: [PayrollService],
})
export class PayrollModule {}
