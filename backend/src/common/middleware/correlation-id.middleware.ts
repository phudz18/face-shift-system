import { randomUUID } from 'node:crypto';
import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Response } from 'express';
import { CORRELATION_ID_HEADER } from '../constants/system.constant.js';
import { TenantContext } from '../context/tenant-context.js';
import type { AuthenticatedRequest } from '../decorators/current-user.decorator.js';

@Injectable()
export class CorrelationIdMiddleware implements NestMiddleware {
  use(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
    const incomingId = req.header(CORRELATION_ID_HEADER)?.trim();
    const correlationId =
      incomingId && incomingId.length > 0 ? incomingId : randomUUID();

    req.correlationId = correlationId;
    res.setHeader('X-Correlation-Id', correlationId);

    const forwarded = req.headers['x-forwarded-for'];
    const rawIp =
      typeof forwarded === 'string' && forwarded.trim().length > 0
        ? (forwarded.split(',')[0]?.trim() ?? req.ip)
        : req.ip;
    const ipAddress = rawIp ? rawIp.slice(0, 64) : undefined;

    TenantContext.run({ correlationId, ipAddress }, () => {
      next();
    });
  }
}
