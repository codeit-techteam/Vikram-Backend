import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Observable, tap } from 'rxjs';
import type { Request, Response } from 'express';

/**
 * Logs endpoint duration + request id without auth tokens or bodies.
 * Helps correlate DigitalOcean logs with app `[perf]` lines.
 */
@Injectable()
export class RequestTimingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HttpTiming');

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const http = context.switchToHttp();
    const req = http.getRequest<Request & { requestId?: string }>();
    const res = http.getResponse<Response>();
    const started = Date.now();
    const requestId =
      (typeof req.headers['x-request-id'] === 'string' &&
        req.headers['x-request-id']) ||
      randomUUID().slice(0, 12);
    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    const method = req.method;
    const path = req.originalUrl?.split('?')[0] ?? req.url;

    return next.handle().pipe(
      tap({
        next: () => {
          const ms = Date.now() - started;
          if (ms >= 200 || path.includes('/orders') || path.includes('/products')) {
            this.logger.log(
              `${requestId} ${method} ${path} ${res.statusCode} ${ms}ms`,
            );
          }
        },
        error: (err: { status?: number; statusCode?: number }) => {
          const ms = Date.now() - started;
          const status = err?.status ?? err?.statusCode ?? res.statusCode ?? 500;
          this.logger.warn(
            `${requestId} ${method} ${path} ${status} ${ms}ms`,
          );
        },
      }),
    );
  }
}
