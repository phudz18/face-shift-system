import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpStatus,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { ErrorCode, type ErrorCodeType } from '../constants/error-codes.constant.js';
import { buildErrorResponseBody } from './all-exceptions.filter.js';

@Catch(Prisma.PrismaClientKnownRequestError)
export class PrismaExceptionFilter implements ExceptionFilter {
  catch(
    exception: Prisma.PrismaClientKnownRequestError,
    host: ArgumentsHost,
  ): void {
    const response = host.switchToHttp().getResponse<Response>();

    let statusCode = HttpStatus.BAD_REQUEST;
    let errorCode: ErrorCodeType = ErrorCode.ERR_VALIDATION;
    let message = 'Yêu cầu thao tác dữ liệu không hợp lệ.';

    switch (exception.code) {
      case 'P2002': {
        statusCode = HttpStatus.CONFLICT;
        errorCode = ErrorCode.ERR_CONFLICT;
        const rawTarget = exception.meta?.target;
        const target = Array.isArray(rawTarget)
          ? rawTarget.map((item) => String(item)).join(', ')
          : typeof rawTarget === 'string'
            ? rawTarget
            : 'field';
        message = `Dữ liệu bị trùng lặp giá trị duy nhất (${target}).`;
        break;
      }
      case 'P2025': {
        statusCode = HttpStatus.NOT_FOUND;
        errorCode = ErrorCode.ERR_NOT_FOUND;
        message = 'Không tìm thấy bản ghi dữ liệu tương ứng.';
        break;
      }
      case 'P2003': {
        statusCode = HttpStatus.BAD_REQUEST;
        errorCode = ErrorCode.ERR_VALIDATION;
        message = 'Tham chiếu khóa ngoại dữ liệu không hợp lệ.';
        break;
      }
      default:
        break;
    }

    response.status(statusCode).json(
      buildErrorResponseBody({
        statusCode,
        errorCode,
        message,
        errors: [],
      }),
    );
  }
}
