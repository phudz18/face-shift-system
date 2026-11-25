import { Injectable, Logger, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Response } from 'express';
import type { AuthenticatedRequest } from '../decorators/current-user.decorator.js';

@Injectable()
export class HttpLoggerMiddleware implements NestMiddleware {
  private readonly logger = new Logger('HTTP');

  use(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
    const startTime = Date.now();
    const { method, originalUrl } = req;

    res.on('finish', () => {
      const durationMs = Date.now() - startTime;
      const correlationId = req.correlationId ?? '-';
      this.logger.log(
        `${method} ${originalUrl} ${res.statusCode} - ${durationMs}ms [${correlationId}]`,
      );
    });

    next();
  }
}
