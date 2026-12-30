import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import {
  classifyDatabaseError,
  formatDatabaseDiagnostic,
  isDatabaseInfrastructureError,
} from '../database/postgres-url';
import { classifyRedisError } from '../database/redis-errors';
import { Prisma } from '../../../generated/prisma/client';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    let exceptionResponse: string | object =
      exception instanceof HttpException
        ? exception.getResponse()
        : 'Internal server error';

    if (!(exception instanceof HttpException)) {
      if (exception instanceof Prisma.PrismaClientValidationError) {
        status = HttpStatus.BAD_REQUEST;
        exceptionResponse = 'Invalid filter or request value';
      } else if (exception instanceof Prisma.PrismaClientKnownRequestError) {
        if (exception.code === 'P2023' || exception.code === 'P2007') {
          status = HttpStatus.BAD_REQUEST;
          exceptionResponse = 'Invalid identifier or request value';
        } else if (exception.code === 'P2002') {
          status = HttpStatus.CONFLICT;
          exceptionResponse =
            'Vehicle, driver or order is no longer available.';
        } else if (exception.code === 'P2003' || exception.code === 'P2014') {
          status = HttpStatus.BAD_REQUEST;
          exceptionResponse = 'Related dispatch record is missing or invalid';
        } else if (exception.code === 'P2025') {
          status = HttpStatus.NOT_FOUND;
          exceptionResponse = 'Selected order or vehicle was not found.';
        } else if (exception.code === 'P2028') {
          status = HttpStatus.SERVICE_UNAVAILABLE;
          exceptionResponse =
            'Dispatch could not be completed because the database timed out.';
        } else if (isDatabaseInfrastructureError(exception)) {
          const diagnostic = classifyDatabaseError(exception);
          status = HttpStatus.SERVICE_UNAVAILABLE;
          exceptionResponse =
            'Database temporarily unavailable. Please try again shortly.';
          this.logger.error(
            formatDatabaseDiagnostic(
              diagnostic,
              {},
              process.env.NODE_ENV ?? 'unknown',
            ),
          );
        }
      } else if (isDatabaseInfrastructureError(exception)) {
        const diagnostic = classifyDatabaseError(exception);
        status = HttpStatus.SERVICE_UNAVAILABLE;
        exceptionResponse =
          'Database temporarily unavailable. Please try again shortly.';
        this.logger.error(
          formatDatabaseDiagnostic(
            diagnostic,
            {},
            process.env.NODE_ENV ?? 'unknown',
          ),
        );
      } else {
        const redisDiagnostic = classifyRedisError(exception);
        if (redisDiagnostic.category === 'REDIS_RATE_LIMITED') {
          status = HttpStatus.SERVICE_UNAVAILABLE;
          exceptionResponse =
            'Cache service temporarily unavailable. Please try again shortly.';
          this.logger.error(
            `${redisDiagnostic.category} reason=${redisDiagnostic.reason}`,
          );
        }
      }
    }

    const message =
      typeof exceptionResponse === 'string'
        ? exceptionResponse
        : ((exceptionResponse as Record<string, unknown>).message ??
          'Internal server error');

    const messageText = Array.isArray(message)
      ? message.join(', ')
      : String(message);

    const errorBody: Record<string, unknown> = {
      success: false,
      message: messageText,
      error: messageText,
      statusCode: status,
      timestamp: new Date().toISOString(),
      path: request.url,
      method: request.method,
    };

    if (
      typeof exceptionResponse === 'object' &&
      exceptionResponse &&
      'code' in exceptionResponse &&
      typeof (exceptionResponse as { code?: unknown }).code === 'string'
    ) {
      errorBody.code = (exceptionResponse as { code: string }).code;
    }

    if (
      typeof exceptionResponse === 'object' &&
      exceptionResponse &&
      typeof (exceptionResponse as { retryable?: unknown }).retryable ===
        'boolean'
    ) {
      errorBody.retryable = (
        exceptionResponse as { retryable: boolean }
      ).retryable;
    }

    if (status >= HttpStatus.INTERNAL_SERVER_ERROR) {
      this.logger.error(
        `${request.method} ${request.url}`,
        exception instanceof Error ? exception.stack : String(exception),
      );
    }

    response.status(status).json(errorBody);
  }
}
