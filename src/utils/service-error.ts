import {StatusCodes} from 'http-status-codes';
import {defaultErrorCode, type ErrorCode} from '../contracts/response';

export class ServiceError extends Error {
  statusCode: number;
  status: string;
  data: any;
  errorStack: any;
  code: ErrorCode;

  constructor(
    message: string,
    statusCode: number,
    data: any = null,
    status: 'failed' | 'success' = 'failed',
    errorStack?: any,
    code: ErrorCode = defaultErrorCode(statusCode),
  ) {
    super(message);
    Object.setPrototypeOf(this, new.target.prototype);

    this.status = status;
    this.statusCode = statusCode;
    this.data = data;
    this.errorStack = errorStack;
    this.code = code;

    Error.captureStackTrace(this);
  }
}

export class BadRequestException extends ServiceError {
  constructor(message = 'Bad request', data?: any) {
    super(message, StatusCodes.BAD_REQUEST, data, 'failed');
  }
}

export class UnauthorizedException extends ServiceError {
  constructor(message = 'Unauthorized user', data?: any) {
    super(message, StatusCodes.UNAUTHORIZED, data, 'failed');
  }
}

export class InternalServerErrorException extends ServiceError {
  constructor(message = 'Internal server error', data?: any) {
    super(message, StatusCodes.INTERNAL_SERVER_ERROR, data, 'failed');
  }
}

export class ExpectationFailedException extends ServiceError {
  constructor(message: string, data?: any) {
    super(message, StatusCodes.EXPECTATION_FAILED, data, 'failed');
  }
}

export class ServiceUnavailableException extends ServiceError {
  constructor(message = 'Service unavilable', data?: any) {
    super(message, StatusCodes.SERVICE_UNAVAILABLE, data, 'failed');
  }
}

export class NotFoundException extends ServiceError {
  constructor(message = 'Not found', data?: any) {
    super(message, StatusCodes.NOT_FOUND, data, 'failed');
  }
}

export class TooManyRequestsException extends ServiceError {
  constructor(message = 'Too many request', data?: any) {
    super(message, StatusCodes.TOO_MANY_REQUESTS, data, 'failed');
  }
}

export class ActionNotAllowed extends ServiceError {
  constructor(message = 'Action not allowed', data?: any) {
    super(message, StatusCodes.FORBIDDEN, data, 'failed');
  }
}

export class ForbiddenException extends ServiceError {
  constructor(
    message = 'Storage limit exceeded',
    data?: {used?: number; limit?: number},
  ) {
    super(message, StatusCodes.FORBIDDEN, data, 'failed');
  }
}

export class UnprocessableContent extends ServiceError {
  constructor(message: string, data?: any) {
    super(message, StatusCodes.UNPROCESSABLE_ENTITY, data, 'failed');
  }
}

export class ConflictException extends ServiceError {
  constructor(message = 'Conflict', data?: any) {
    super(message, StatusCodes.CONFLICT, data, 'failed');
  }
}

export class SessionTimeout extends ServiceError {
  constructor(message = 'Session expired', data?: any) {
    super(message, 440, data, 'failed');
  }
}
