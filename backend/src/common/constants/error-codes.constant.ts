import { HttpException, HttpStatus } from '@nestjs/common';

export const ErrorCode = {
  ERR_UNAUTHORIZED: 'ERR_UNAUTHORIZED',
  ERR_TOKEN_EXPIRED: 'ERR_TOKEN_EXPIRED',
  ERR_FORBIDDEN_ROLE: 'ERR_FORBIDDEN_ROLE',
  ERR_TENANT_NOT_FOUND: 'ERR_TENANT_NOT_FOUND',
  ERR_EMPLOYEE_NOT_ACTIVE: 'ERR_EMPLOYEE_NOT_ACTIVE',
  ERR_CUTOFF_TIME_PASSED: 'ERR_CUTOFF_TIME_PASSED',
  ERR_SHIFT_OVERLAP: 'ERR_SHIFT_OVERLAP',
  ERR_SHIFT_REST_PERIOD: 'ERR_SHIFT_REST_PERIOD',
  ERR_SHIFT_MAX_CAPACITY: 'ERR_SHIFT_MAX_CAPACITY',
  ERR_FACE_NOT_MATCHED: 'ERR_FACE_NOT_MATCHED',
  ERR_FACE_LIVENESS_FAILED: 'ERR_FACE_LIVENESS_FAILED',
  ERR_IDEMPOTENCY_DUPLICATE: 'ERR_IDEMPOTENCY_DUPLICATE',
  ERR_TOO_MANY_REQUESTS: 'ERR_TOO_MANY_REQUESTS',
  ERR_PERIOD_LOCKED: 'ERR_PERIOD_LOCKED',
  ERR_VALIDATION: 'ERR_VALIDATION',
  ERR_NOT_FOUND: 'ERR_NOT_FOUND',
  ERR_CONFLICT: 'ERR_CONFLICT',
  ERR_INTERNAL_SERVER: 'ERR_INTERNAL_SERVER',
} as const;

export type ErrorCodeType = (typeof ErrorCode)[keyof typeof ErrorCode];

export const ERROR_HTTP_STATUS: Record<ErrorCodeType, HttpStatus> = {
  [ErrorCode.ERR_UNAUTHORIZED]: HttpStatus.UNAUTHORIZED,
  [ErrorCode.ERR_TOKEN_EXPIRED]: HttpStatus.UNAUTHORIZED,
  [ErrorCode.ERR_FORBIDDEN_ROLE]: HttpStatus.FORBIDDEN,
  [ErrorCode.ERR_TENANT_NOT_FOUND]: HttpStatus.NOT_FOUND,
  [ErrorCode.ERR_EMPLOYEE_NOT_ACTIVE]: HttpStatus.BAD_REQUEST,
  [ErrorCode.ERR_CUTOFF_TIME_PASSED]: HttpStatus.BAD_REQUEST,
  [ErrorCode.ERR_SHIFT_OVERLAP]: HttpStatus.CONFLICT,
  [ErrorCode.ERR_SHIFT_REST_PERIOD]: HttpStatus.BAD_REQUEST,
  [ErrorCode.ERR_SHIFT_MAX_CAPACITY]: HttpStatus.CONFLICT,
  [ErrorCode.ERR_FACE_NOT_MATCHED]: HttpStatus.NOT_FOUND,
  [ErrorCode.ERR_FACE_LIVENESS_FAILED]: HttpStatus.BAD_REQUEST,
  [ErrorCode.ERR_IDEMPOTENCY_DUPLICATE]: HttpStatus.CONFLICT,
  [ErrorCode.ERR_TOO_MANY_REQUESTS]: HttpStatus.TOO_MANY_REQUESTS,
  [ErrorCode.ERR_PERIOD_LOCKED]: HttpStatus.FORBIDDEN,
  [ErrorCode.ERR_VALIDATION]: HttpStatus.BAD_REQUEST,
  [ErrorCode.ERR_NOT_FOUND]: HttpStatus.NOT_FOUND,
  [ErrorCode.ERR_CONFLICT]: HttpStatus.CONFLICT,
  [ErrorCode.ERR_INTERNAL_SERVER]: HttpStatus.INTERNAL_SERVER_ERROR,
};

export interface BusinessExceptionPayload {
  errorCode: ErrorCodeType;
  message: string;
  errors?: string[];
}

export class BusinessException extends HttpException {
  readonly errorCode: ErrorCodeType;
  readonly errors: string[];

  constructor(
    errorCode: ErrorCodeType,
    message: string,
    errors: string[] = [],
    statusCode?: HttpStatus,
  ) {
    const resolvedStatus =
      statusCode ??
      ERROR_HTTP_STATUS[errorCode] ??
      HttpStatus.INTERNAL_SERVER_ERROR;

    super(
      {
        errorCode,
        message,
        errors,
      } satisfies BusinessExceptionPayload,
      resolvedStatus,
    );

    this.errorCode = errorCode;
    this.errors = errors;
  }
}
