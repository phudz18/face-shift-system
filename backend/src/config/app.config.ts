import { registerAs } from '@nestjs/config';
import { Environment } from './env.validation.js';

export interface AppConfig {
  nodeEnv: Environment;
  port: number;
  apiPrefix: string;
  corsOrigin: string;
}

export default registerAs(
  'app',
  (): AppConfig => ({
    nodeEnv:
      (process.env.NODE_ENV as Environment | undefined) ??
      Environment.Development,
    port: Number.parseInt(process.env.PORT ?? '3000', 10),
    apiPrefix: process.env.API_PREFIX ?? 'api/v1',
    corsOrigin: process.env.CORS_ORIGIN ?? '*',
  }),
);

