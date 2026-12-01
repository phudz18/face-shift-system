import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  buildRedisConnectionOptions,
  type RedisConfig,
} from '../../config/redis.config.js';
import { QUEUE_NAMES } from './queue.constant.js';

@Global()
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const redisConfig = configService.get<RedisConfig>('redis');
        return {
          connection: {
            ...buildRedisConnectionOptions(redisConfig),
            maxRetriesPerRequest: null,
            enableReadyCheck: false,
          },
          defaultJobOptions: {
            attempts: 3,
            backoff: {
              type: 'exponential',
              delay: 2000,
            },
            removeOnComplete: 100,
            removeOnFail: 500,
          },
        };
      },
    }),
    BullModule.registerQueue(
      { name: QUEUE_NAMES.ATTENDANCE_SUMMARY },
      { name: QUEUE_NAMES.AUTO_SCHEDULE },
      { name: QUEUE_NAMES.PAYROLL },
      { name: QUEUE_NAMES.NOTIFICATION },
    ),
  ],
  exports: [BullModule],
})
export class QueueModule {}
