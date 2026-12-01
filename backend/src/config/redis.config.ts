import { registerAs } from '@nestjs/config';

export interface RedisConfig {
  url: string;
  host: string;
  port: number;
  username: string;
  password: string;
  tls: boolean;
}

export interface RedisConnectionParams {
  host: string;
  port: number;
  username?: string;
  password?: string;
  tls?: Record<string, never>;
}

export function buildRedisConnectionOptions(
  config?: RedisConfig,
): RedisConnectionParams {
  const rawUrl = config?.url?.trim();

  if (rawUrl) {
    const parsed = new URL(rawUrl);
    const isTls = parsed.protocol === 'rediss:' || Boolean(config?.tls);
    return {
      host: parsed.hostname,
      port: parsed.port ? Number.parseInt(parsed.port, 10) : 6379,
      ...(parsed.username
        ? { username: decodeURIComponent(parsed.username) }
        : {}),
      ...(parsed.password
        ? { password: decodeURIComponent(parsed.password) }
        : {}),
      ...(isTls ? { tls: {} } : {}),
    };
  }

  return {
    host: config?.host ?? 'localhost',
    port: config?.port ?? 6379,
    ...(config?.username ? { username: config.username } : {}),
    ...(config?.password ? { password: config.password } : {}),
    ...(config?.tls ? { tls: {} } : {}),
  };
}

export default registerAs(
  'redis',
  (): RedisConfig => ({
    url: process.env.REDIS_URL ?? '',
    host: process.env.REDIS_HOST ?? 'localhost',
    port: Number.parseInt(process.env.REDIS_PORT ?? '6379', 10),
    username: process.env.REDIS_USERNAME ?? '',
    password: process.env.REDIS_PASSWORD ?? '',
    tls: process.env.REDIS_TLS === 'true',
  }),
);
