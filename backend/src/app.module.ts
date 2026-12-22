import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { createObserveModule } from '@nestjs/observe';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard.js';
import { RolesGuard } from './common/guards/roles.guard.js';
import { TenantGuard } from './common/guards/tenant.guard.js';
import { CorrelationIdMiddleware } from './common/middleware/correlation-id.middleware.js';
import { HttpLoggerMiddleware } from './common/middleware/http-logger.middleware.js';
import appConfig from './config/app.config.js';
import databaseConfig from './config/database.config.js';
import { validateEnv } from './config/env.validation.js';
import googleConfig from './config/google.config.js';
import jwtConfig from './config/jwt.config.js';
import redisConfig from './config/redis.config.js';
import storageConfig from './config/storage.config.js';
import { PrismaModule } from './core/database/prisma.module.js';
import { QueueModule } from './core/queue/queue.module.js';
import { RedisModule } from './core/redis/redis.module.js';
import { StorageModule } from './core/storage/storage.module.js';
import { AttendanceModule } from './modules/attendance/attendance.module.js';
import { AuditModule } from './modules/audit/audit.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { BiometricModule } from './modules/biometric/biometric.module.js';
import { EmployeeModule } from './modules/employee/employee.module.js';
import { LeaveModule } from './modules/leave/leave.module.js';
import { NotificationModule } from './modules/notification/notification.module.js';
import { PayrollModule } from './modules/payroll/payroll.module.js';
import { ShiftModule } from './modules/shift/shift.module.js';
import { TenantModule } from './modules/tenant/tenant.module.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      expandVariables: true,
      validate: validateEnv,
      load: [
        appConfig,
        databaseConfig,
        jwtConfig,
        redisConfig,
        storageConfig,
        googleConfig,
      ],
    }),
    // Distributed tracing, auto-correlated logs, request/job metrics, error
    // telemetry, alarms, and more — out of the box. Sign up at https://observe.nestjs.com
    ObserveModule.forRoot({
      appKey: process.env.OBSERVE_APP_KEY ?? '',
      appSecret: process.env.OBSERVE_APP_SECRET ?? '',
      serviceId: 'face-shift-backend',
      shutdownFlushTimeout: process.env.OBSERVE_APP_KEY ? 2000 : 0,
    }),
    PrismaModule,
    RedisModule,
    QueueModule,
    StorageModule,
    AuthModule,
    AuditModule,
    TenantModule,
    EmployeeModule,
    BiometricModule,
    ShiftModule,
    AttendanceModule,
    LeaveModule,
    PayrollModule,
    NotificationModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: TenantGuard,
    },
    {
      provide: APP_GUARD,
      useClass: RolesGuard,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(CorrelationIdMiddleware, HttpLoggerMiddleware)
      .forRoutes('*');
  }
}
