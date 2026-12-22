import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { NotificationController } from './notification.controller.js';
import { NotificationGateway } from './notification.gateway.js';
import {
  NotificationProcessor,
  NotificationService,
} from './notification.service.js';

@Module({
  imports: [AuthModule],
  controllers: [NotificationController],
  providers: [
    NotificationGateway,
    NotificationService,
    NotificationProcessor,
  ],
  exports: [NotificationService],
})
export class NotificationModule {}
