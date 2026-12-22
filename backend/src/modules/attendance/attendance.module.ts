import { Module } from '@nestjs/common';
import { BiometricModule } from '../biometric/biometric.module.js';
import { EmployeeModule } from '../employee/employee.module.js';
import { NotificationModule } from '../notification/notification.module.js';
import { ShiftModule } from '../shift/shift.module.js';
import { TenantModule } from '../tenant/tenant.module.js';
import { AttendanceSummaryController } from './attendance-summary.controller.js';
import {
  AttendanceSummaryProcessor,
  AttendanceSummaryService,
} from './attendance-summary.service.js';
import { AttendanceController } from './attendance.controller.js';
import { AttendanceService } from './attendance.service.js';

@Module({
  imports: [
    TenantModule,
    EmployeeModule,
    BiometricModule,
    ShiftModule,
    NotificationModule,
  ],
  controllers: [AttendanceController, AttendanceSummaryController],
  providers: [
    AttendanceService,
    AttendanceSummaryService,
    AttendanceSummaryProcessor,
  ],
  exports: [AttendanceService, AttendanceSummaryService],
})
export class AttendanceModule {}
