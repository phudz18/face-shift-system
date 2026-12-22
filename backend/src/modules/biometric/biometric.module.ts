import { Module } from '@nestjs/common';
import { EmployeeModule } from '../employee/employee.module.js';
import { TenantModule } from '../tenant/tenant.module.js';
import { BiometricController } from './biometric.controller.js';
import { BiometricService } from './biometric.service.js';
import { KioskController } from './kiosk.controller.js';

@Module({
  imports: [TenantModule, EmployeeModule],
  controllers: [BiometricController, KioskController],
  providers: [BiometricService],
  exports: [BiometricService],
})
export class BiometricModule {}
