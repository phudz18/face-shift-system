import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  BusinessException,
  ErrorCode,
  type ErrorCodeType,
} from '../constants/error-codes.constant.js';
import type { AuthenticatedRequest } from '../decorators/current-user.decorator.js';
import type { ApiErrorResponseDto } from '../dto/api-response.dto.js';

export function mapHttpStatusToErrorCode(statusCode: number): ErrorCodeType {
  switch (statusCode) {
    case HttpStatus.UNAUTHORIZED:
      return ErrorCode.ERR_UNAUTHORIZED;
    case HttpStatus.FORBIDDEN:
      return ErrorCode.ERR_FORBIDDEN_ROLE;
    case HttpStatus.NOT_FOUND:
      return ErrorCode.ERR_NOT_FOUND;
    case HttpStatus.CONFLICT:
      return ErrorCode.ERR_CONFLICT;
    case HttpStatus.TOO_MANY_REQUESTS:
      return ErrorCode.ERR_TOO_MANY_REQUESTS;
    case HttpStatus.BAD_REQUEST:
      return ErrorCode.ERR_VALIDATION;
    default:
      return ErrorCode.ERR_INTERNAL_SERVER;
  }
}

export function buildErrorResponseBody(params: {
  statusCode: number;
  errorCode: ErrorCodeType;
  message: string;
  errors?: string[];
}): ApiErrorResponseDto {
  return {
    success: false,
    statusCode: params.statusCode,
    errorCode: params.errorCode,
    message: params.message,
    errors: params.errors ?? [],
    timestamp: new Date().toISOString(),
  };
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<AuthenticatedRequest>();
    const correlationId = request.correlationId ?? '-';

    if (exception instanceof BusinessException) {
      const statusCode = exception.getStatus();
      response.status(statusCode).json(
        buildErrorResponseBody({
          statusCode,
          errorCode: exception.errorCode,
          message: exception.message,
          errors: exception.errors,
        }),
      );
      return;
    }

    if (exception instanceof HttpException) {
      const statusCode = exception.getStatus();
      const rawResponse = exception.getResponse();

      let message = exception.message;
      let errors: string[] = [];
      let errorCode = mapHttpStatusToErrorCode(statusCode);

      if (typeof rawResponse === 'object' && rawResponse !== null) {
        const body = rawResponse as Record<string, unknown>;
        if (typeof body.errorCode === 'string') {
          errorCode = body.errorCode as ErrorCodeType;
        }
        if (Array.isArray(body.message)) {
          errors = body.message.map(String);
          message = 'Dữ liệu đầu vào không hợp lệ.';
        } else if (typeof body.message === 'string') {
          message = body.message;
        }
        if (Array.isArray(body.errors)) {
          errors = body.errors.map(String);
        }
      }

      response.status(statusCode).json(
        buildErrorResponseBody({
          statusCode,
          errorCode,
          message,
          errors,
        }),
      );
      return;
    }

    const errorMessage =
      exception instanceof Error ? exception.message : 'Unknown internal error';
    const stack = exception instanceof Error ? exception.stack : undefined;

    this.logger.error(
      `Unhandled exception [${correlationId}] ${request.method} ${request.originalUrl}: ${errorMessage}`,
      stack,
    );

    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json(
      buildErrorResponseBody({
        statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
        errorCode: ErrorCode.ERR_INTERNAL_SERVER,
        message: 'Lỗi hệ thống nội bộ. Vui lòng thử lại sau.',
        errors: [],
      }),
    );
  }
}
