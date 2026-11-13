import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';

const WINDOW_MS = 60_000;
const MAX_VERIFY_PER_WINDOW = 8;
const MAX_TRACKED = 20_000;

type Bucket = { count: number; resetAt: number };

/**
 * GST verify hits a paid third-party API — keep per-customer/IP volume bounded.
 */
@Injectable()
export class GstVerifyRateLimitGuard implements CanActivate {
  private readonly buckets = new Map<string, Bucket>();

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const key = this.clientKey(request);
    const now = Date.now();
    this.evict(now);

    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + WINDOW_MS });
      return true;
    }

    if (bucket.count >= MAX_VERIFY_PER_WINDOW) {
      throw new HttpException(
        'Too many GST verification attempts. Please wait a minute and try again.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    bucket.count += 1;
    return true;
  }

  private clientKey(request: Request): string {
    const user = (request as Request & { user?: { sub?: string; id?: string } })
      .user;
    const userId = user?.sub ?? user?.id;
    if (userId) return `gst-verify:user:${userId}`;
    return `gst-verify:ip:${request.ip ?? 'unknown'}`;
  }

  private evict(now: number): void {
    if (this.buckets.size < MAX_TRACKED) return;
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
  }
}
