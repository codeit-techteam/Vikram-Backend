import { HttpException, HttpStatus } from '@nestjs/common';

type CounterBucket = {
  count: number;
  resetAt: number;
};

type CooldownBucket = {
  availableAt: number;
};

/**
 * Process-local OTP rate limiting. Used when Redis is disabled so production
 * still has send/verify abuse controls without new infrastructure.
 */
export class OtpRateLimiter {
  private readonly sendCounters = new Map<string, CounterBucket>();
  private readonly verifyCounters = new Map<string, CounterBucket>();
  private readonly resendCooldowns = new Map<string, CooldownBucket>();
  private readonly inFlight = new Set<string>();
  private readonly ipSendCounters = new Map<string, CounterBucket>();

  constructor(
    private readonly options: {
      maxSendsPerWindow: number;
      sendWindowMs: number;
      maxVerifyAttempts: number;
      verifyWindowMs: number;
      resendCooldownMs: number;
      maxIpSendsPerWindow: number;
      ipWindowMs: number;
      maxTrackedKeys?: number;
    },
  ) {}

  beginSend(
    phone: string,
    ip?: string | null,
    options?: { skipSendWindow?: boolean },
  ): void {
    this.evictIfNeeded();
    this.enforceResendCooldown(phone);

    // Play Reviewer allowlist may skip the rolling send window so Console
    // retries are not blocked after test traffic; cooldown still applies.
    if (!options?.skipSendWindow) {
      this.enforceCounter(
        this.sendCounters,
        phone,
        this.options.maxSendsPerWindow,
        this.options.sendWindowMs,
        'Too many OTP requests. Please wait before requesting again.',
      );
    } else {
      this.sendCounters.delete(phone);
    }

    if (ip && !options?.skipSendWindow) {
      this.enforceCounter(
        this.ipSendCounters,
        ip,
        this.options.maxIpSendsPerWindow,
        this.options.ipWindowMs,
        'Too many OTP requests from this network. Please wait and try again.',
      );
    }

    if (this.inFlight.has(phone)) {
      throw new HttpException(
        'An OTP request is already in progress. Please wait a moment.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    this.inFlight.add(phone);
  }

  /** Clears send/cooldown state for a phone (e.g. after deploy diagnostics). */
  clearSendState(phone: string): void {
    this.sendCounters.delete(phone);
    this.resendCooldowns.delete(phone);
    this.inFlight.delete(phone);
  }

  completeSend(phone: string, success: boolean): void {
    this.inFlight.delete(phone);
    if (success) {
      this.resendCooldowns.set(phone, {
        availableAt: Date.now() + this.options.resendCooldownMs,
      });
      this.verifyCounters.delete(phone);
    }
  }

  getResendAvailableIn(phone: string): number {
    const bucket = this.resendCooldowns.get(phone);
    if (!bucket) return 0;
    return Math.max(0, Math.ceil((bucket.availableAt - Date.now()) / 1000));
  }

  beginVerify(phone: string): void {
    this.evictIfNeeded();
    const bucket = this.verifyCounters.get(phone);
    const now = Date.now();
    if (bucket && bucket.resetAt > now && bucket.count >= this.options.maxVerifyAttempts) {
      throw new HttpException(
        'Maximum OTP verification attempts exceeded. Please request a new OTP.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  recordFailedVerify(phone: string): void {
    const now = Date.now();
    const bucket = this.verifyCounters.get(phone);
    if (!bucket || bucket.resetAt <= now) {
      this.verifyCounters.set(phone, {
        count: 1,
        resetAt: now + this.options.verifyWindowMs,
      });
      return;
    }
    bucket.count += 1;
  }

  clearVerifyAttempts(phone: string): void {
    this.verifyCounters.delete(phone);
  }

  private enforceResendCooldown(phone: string): void {
    const remaining = this.getResendAvailableIn(phone);
    if (remaining > 0) {
      throw new HttpException(
        {
          success: false,
          message: `Please wait ${remaining}s before requesting another OTP.`,
          code: 'OTP_RESEND_COOLDOWN',
          retryable: true,
          resendAvailableIn: remaining,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private enforceCounter(
    map: Map<string, CounterBucket>,
    key: string,
    max: number,
    windowMs: number,
    message: string,
  ): void {
    const now = Date.now();
    const bucket = map.get(key);
    if (!bucket || bucket.resetAt <= now) {
      map.set(key, { count: 1, resetAt: now + windowMs });
      return;
    }

    if (bucket.count >= max) {
      throw new HttpException(message, HttpStatus.TOO_MANY_REQUESTS);
    }

    bucket.count += 1;
  }

  private evictIfNeeded(): void {
    const max = this.options.maxTrackedKeys ?? 10_000;
    const total =
      this.sendCounters.size +
      this.verifyCounters.size +
      this.resendCooldowns.size +
      this.ipSendCounters.size;
    if (total < max) return;

    const now = Date.now();
    for (const [key, bucket] of this.sendCounters) {
      if (bucket.resetAt <= now) this.sendCounters.delete(key);
    }
    for (const [key, bucket] of this.verifyCounters) {
      if (bucket.resetAt <= now) this.verifyCounters.delete(key);
    }
    for (const [key, bucket] of this.ipSendCounters) {
      if (bucket.resetAt <= now) this.ipSendCounters.delete(key);
    }
    for (const [key, bucket] of this.resendCooldowns) {
      if (bucket.availableAt <= now) this.resendCooldowns.delete(key);
    }
  }
}
