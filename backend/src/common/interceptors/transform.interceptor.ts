import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import { map, Observable } from 'rxjs';
import { SKIP_TRANSFORM_KEY } from '../constants/system.constant.js';
import type {
  ApiResponseDto,
  PaginatedResult,
} from '../dto/api-response.dto.js';

function isPaginatedResult(value: unknown): value is PaginatedResult<unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return Array.isArray(candidate.items) && typeof candidate.meta === 'object';
}

function isAlreadyWrappedResponse(
  value: unknown,
): value is ApiResponseDto<unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.success === 'boolean' &&
    typeof candidate.statusCode === 'number' &&
    'message' in candidate
  );
}

@Injectable()
export class TransformInterceptor<T>
  implements NestInterceptor<T, ApiResponseDto<T> | ApiResponseDto<unknown> | T>
{
  constructor(private readonly reflector: Reflector) {}

  intercept(
    context: ExecutionContext,
    next: CallHandler<T>,
  ): Observable<ApiResponseDto<T> | ApiResponseDto<unknown> | T> {
    const skipTransform = this.reflector.getAllAndOverride<boolean>(
      SKIP_TRANSFORM_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (skipTransform) {
      return next.handle();
    }

    const response = context.switchToHttp().getResponse<Response>();

    return next.handle().pipe(
      map((payload) => {
        if (isAlreadyWrappedResponse(payload)) {
          return payload;
        }

        const statusCode = response.statusCode;

        if (isPaginatedResult(payload)) {
          return {
            success: true,
            statusCode,
            message: payload.message ?? 'Thao tác thành công',
            data: payload.items,
            meta: payload.meta,
          };
        }

        return {
          success: true,
          statusCode,
          message: 'Thao tác thành công',
          data: payload,
        };
      }),
    );
  }
}
