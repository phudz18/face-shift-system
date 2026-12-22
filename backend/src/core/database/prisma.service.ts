import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

function buildResilientDatabaseUrl(
  rawUrl: string | undefined,
): string | undefined {
  if (!rawUrl) {
    return undefined;
  }
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.searchParams.has('connect_timeout')) {
      parsed.searchParams.set('connect_timeout', '8');
    }
    if (!parsed.searchParams.has('pool_timeout')) {
      parsed.searchParams.set('pool_timeout', '20');
    }
    if (
      !parsed.searchParams.has('connection_limit') &&
      parsed.hostname.endsWith('.pooler.supabase.com')
    ) {
      parsed.searchParams.set('connection_limit', '5');
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    const datasourceUrl = buildResilientDatabaseUrl(process.env.DATABASE_URL);
    super({
      ...(datasourceUrl ? { datasourceUrl } : {}),
      log:
        process.env.NODE_ENV === 'development'
          ? ['warn', 'error']
          : ['error'],
    });
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.$connect();
      this.logger.log('Connected to PostgreSQL via Prisma');
    } catch (error) {
      // Allow boot in test/offline environments where DB is mocked or not started yet
      const message =
        error instanceof Error ? error.message : 'Unknown Prisma error';
      this.logger.warn(`Initial Prisma connection skipped/failed: ${message}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /**
   * Executes a critical write operation inside a PostgreSQL transaction protected
   * by a transaction-scoped advisory lock (pg_advisory_xact_lock).
   */
  async withAdvisoryLock<T>(
    lockKey: string,
    callback: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return this.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey})::bigint)`;
      return callback(tx);
    });
  }
}
