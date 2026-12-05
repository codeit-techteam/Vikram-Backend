import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import { createHash } from 'crypto';
import { RedisService } from '../../common/database/redis.service';
import { PrismaService } from '../../common/database/prisma.service';
import { normalizePhone } from '../../common/utils/phone.util';
import { Msg91OtpService } from './msg91/msg91-otp.service';
import { OtpRateLimiter } from './otp-rate-limiter';
import {
  LOGIN_ATTEMPTS_PREFIX,
  LOGIN_ATTEMPTS_TTL_SECONDS,
  LOGIN_MAX_ATTEMPTS,
  MSG91_OTP_HASH_PLACEHOLDER,
  OTP_ATTEMPTS_PREFIX,
  OTP_LENGTH,
  OTP_MAX_IP_SENDS_PER_WINDOW,
  OTP_MAX_SENDS_PER_WINDOW,
  OTP_MAX_VERIFY_ATTEMPTS,
  OTP_RATE_LIMIT_WINDOW_SECONDS,
  OTP_RATE_PREFIX,
  OTP_REDIS_PREFIX,
  OTP_RESEND_COOLDOWN_SECONDS,
  OTP_TTL_SECONDS,
  PLAY_REVIEW_OTP_HASH_PLACEHOLDER,
} from './otp.constants';
import {
  isPlayReviewMobile,
  resolvePlayReviewOtpConfig,
  safeEqualOtp,
  type PlayReviewOtpConfig,
} from './play-review-otp.util';

export interface SendOtpResult {
  expiresIn: number;
  resendAvailableIn: number;
  /** Present only for local/dev OTP when MSG91 is disabled and non-production. */
  otp?: string;
}

@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name);
  private readonly rateLimiter: OtpRateLimiter;

  constructor(
    private readonly redisService: RedisService,
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly msg91OtpService: Msg91OtpService,
  ) {
    const expirySeconds = this.getExpirySeconds();
    const resendCooldown = this.getResendCooldownSeconds();

    this.rateLimiter = new OtpRateLimiter({
      maxSendsPerWindow: OTP_MAX_SENDS_PER_WINDOW,
      sendWindowMs: OTP_RATE_LIMIT_WINDOW_SECONDS * 1000,
      maxVerifyAttempts: OTP_MAX_VERIFY_ATTEMPTS,
      verifyWindowMs: expirySeconds * 1000,
      resendCooldownMs: resendCooldown * 1000,
      maxIpSendsPerWindow: OTP_MAX_IP_SENDS_PER_WINDOW,
      ipWindowMs: OTP_RATE_LIMIT_WINDOW_SECONDS * 1000,
    });
  }

  async sendOtp(
    mobile: string,
    options?: { ip?: string | null },
  ): Promise<SendOtpResult> {
    const phone = normalizePhone(mobile);
    const expiresIn = this.getExpirySeconds();
    const resendCooldown = this.getResendCooldownSeconds();
    const playReview = this.isPlayReviewPhone(phone);

    // Play reviewer still has resend cooldown + verify attempt limits, but is
    // exempt from the rolling send window so Console retries stay usable.
    if (this.redisService.isEnabled() && !playReview) {
      await this.enforceRedisRateLimit(phone);
    }

    this.rateLimiter.beginSend(phone, playReview ? null : options?.ip, {
      skipSendWindow: playReview,
    });

    try {
      // Play Store reviewer: skip MSG91, never expose OTP in the response.
      if (playReview) {
        await this.sendPlayReviewOtp(phone, expiresIn);
        this.rateLimiter.completeSend(phone, true);
        return {
          expiresIn,
          resendAvailableIn: resendCooldown,
        };
      }

      if (this.msg91OtpService.isEnabled()) {
        await this.sendViaMsg91(phone, expiresIn);
        this.rateLimiter.completeSend(phone, true);
        return {
          expiresIn,
          resendAvailableIn: resendCooldown,
        };
      }

      const otp = await this.sendLocalOtp(phone, expiresIn);
      this.rateLimiter.completeSend(phone, true);

      const result: SendOtpResult = {
        expiresIn,
        resendAvailableIn: resendCooldown,
      };

      if (this.shouldExposeLocalOtp()) {
        result.otp = otp;
      }

      return result;
    } catch (error) {
      this.rateLimiter.completeSend(phone, false);
      throw error;
    }
  }

  async verifyOtp(mobile: string, otp: string): Promise<void> {
    const phone = normalizePhone(mobile);

    // Phone-exact Play reviewer path (works even when MSG91 is enabled).
    if (this.isPlayReviewPhone(phone)) {
      this.rateLimiter.beginVerify(phone);
      try {
        await this.verifyPlayReviewOtp(phone, otp);
        this.rateLimiter.clearVerifyAttempts(phone);
        return;
      } catch (error) {
        this.rateLimiter.recordFailedVerify(phone);
        throw error;
      }
    }

    if (this.isDevBypassOtp(otp)) {
      this.logger.warn(
        `Dev OTP bypass accepted for ******${phone.slice(-4)}`,
      );
      return;
    }

    this.rateLimiter.beginVerify(phone);

    try {
      if (this.msg91OtpService.isEnabled()) {
        await this.verifyViaMsg91(phone, otp);
        this.rateLimiter.clearVerifyAttempts(phone);
        return;
      }

      if (this.redisService.isEnabled()) {
        await this.verifyOtpWithRedis(phone, otp);
        this.rateLimiter.clearVerifyAttempts(phone);
        return;
      }

      await this.verifyOtpWithDatabase(phone, otp);
      this.rateLimiter.clearVerifyAttempts(phone);
    } catch (error) {
      this.rateLimiter.recordFailedVerify(phone);
      throw error;
    }
  }

  getResendAvailableIn(mobile: string): number {
    return this.rateLimiter.getResendAvailableIn(normalizePhone(mobile));
  }

  async enforceLoginAttempts(mobile: string): Promise<void> {
    if (!this.redisService.isEnabled()) {
      return;
    }

    const phone = normalizePhone(mobile);
    const client = this.redisService.getClient();
    const key = `${LOGIN_ATTEMPTS_PREFIX}${phone}`;
    const attempts = parseInt((await client.get(key)) ?? '0', 10);

    if (attempts >= LOGIN_MAX_ATTEMPTS) {
      throw new HttpException(
        'Too many login attempts. Please try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  async recordFailedLoginAttempt(mobile: string): Promise<void> {
    if (!this.redisService.isEnabled()) {
      return;
    }

    const phone = normalizePhone(mobile);
    const client = this.redisService.getClient();
    const key = `${LOGIN_ATTEMPTS_PREFIX}${phone}`;
    const attempts = await client.incr(key);

    if (attempts === 1) {
      await client.expire(key, LOGIN_ATTEMPTS_TTL_SECONDS);
    }
  }

  async clearLoginAttempts(mobile: string): Promise<void> {
    if (!this.redisService.isEnabled()) {
      return;
    }

    const phone = normalizePhone(mobile);
    await this.redisService.getClient().del(`${LOGIN_ATTEMPTS_PREFIX}${phone}`);
  }

  private async sendPlayReviewOtp(
    phone: string,
    expiresIn: number,
  ): Promise<void> {
    const expiresAt = new Date(Date.now() + expiresIn * 1000);
    const otpHash = createHash('sha256')
      .update(`${PLAY_REVIEW_OTP_HASH_PLACEHOLDER}:${phone}:${Date.now()}`)
      .digest('hex');

    await this.prisma.otpRecord.updateMany({
      where: {
        phone,
        purpose: 'LOGIN',
        isUsed: false,
        expiresAt: { gte: new Date() },
      },
      data: { isUsed: true },
    });

    await this.prisma.otpRecord.create({
      data: {
        phone,
        otpHash,
        expiresAt,
        purpose: 'LOGIN',
      },
    });

    this.logger.log(
      `Play review OTP session created for ******${phone.slice(-4)} (MSG91 skipped)`,
    );
  }

  private async verifyPlayReviewOtp(phone: string, otp: string): Promise<void> {
    const record = await this.prisma.otpRecord.findFirst({
      where: {
        phone,
        purpose: 'LOGIN',
        isUsed: false,
        expiresAt: { gte: new Date() },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!record) {
      throw new BadRequestException(
        'OTP expired or not found. Please request a new OTP.',
      );
    }

    if (record.attempts >= OTP_MAX_VERIFY_ATTEMPTS) {
      throw new HttpException(
        'Maximum OTP verification attempts exceeded. Please request a new OTP.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const expected = this.getPlayReviewConfig().otp;
    if (!safeEqualOtp(otp, expected)) {
      await this.prisma.otpRecord.update({
        where: { id: record.id },
        data: { attempts: { increment: 1 } },
      });
      throw new BadRequestException('Invalid OTP. Please try again.');
    }

    await this.prisma.otpRecord.update({
      where: { id: record.id },
      data: { isUsed: true },
    });

    this.logger.warn(
      `Play review OTP accepted for ******${phone.slice(-4)}`,
    );
  }

  private async sendViaMsg91(phone: string, expiresIn: number): Promise<void> {
    const { requestId } = await this.msg91OtpService.sendOtp(phone);
    const expiresAt = new Date(Date.now() + expiresIn * 1000);
    const otpHash = createHash('sha256')
      .update(`${MSG91_OTP_HASH_PLACEHOLDER}:${requestId || phone}:${Date.now()}`)
      .digest('hex');

    // Invalidate prior unused LOGIN sessions for this phone.
    await this.prisma.otpRecord.updateMany({
      where: {
        phone,
        purpose: 'LOGIN',
        isUsed: false,
        expiresAt: { gte: new Date() },
      },
      data: { isUsed: true },
    });

    await this.prisma.otpRecord.create({
      data: {
        phone,
        otpHash,
        expiresAt,
        purpose: 'LOGIN',
      },
    });

    this.logger.log(
      `MSG91 OTP accepted for ******${phone.slice(-4)}${requestId ? ` (request_id=${requestId})` : ''}`,
    );
  }

  private async verifyViaMsg91(phone: string, otp: string): Promise<void> {
    const record = await this.prisma.otpRecord.findFirst({
      where: {
        phone,
        purpose: 'LOGIN',
        isUsed: false,
        expiresAt: { gte: new Date() },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!record) {
      throw new BadRequestException(
        'OTP expired or not found. Please request a new OTP.',
      );
    }

    if (record.attempts >= OTP_MAX_VERIFY_ATTEMPTS) {
      throw new HttpException(
        'Maximum OTP verification attempts exceeded. Please request a new OTP.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    try {
      await this.msg91OtpService.verifyOtp(phone, otp);
    } catch (error) {
      await this.prisma.otpRecord.update({
        where: { id: record.id },
        data: { attempts: { increment: 1 } },
      });
      throw error;
    }

    await this.prisma.otpRecord.update({
      where: { id: record.id },
      data: { isUsed: true },
    });
  }

  private async sendLocalOtp(phone: string, expiresIn: number): Promise<string> {
    const otp = this.generateOtp();
    const otpHash = await bcrypt.hash(otp, 10);
    const expiresAt = new Date(Date.now() + expiresIn * 1000);

    if (this.redisService.isEnabled()) {
      const client = this.redisService.getClient();
      await client.setex(
        `${OTP_REDIS_PREFIX}${phone}`,
        expiresIn,
        otpHash,
      );
      await client.del(`${OTP_ATTEMPTS_PREFIX}${phone}`);
    }

    await this.prisma.otpRecord.create({
      data: {
        phone,
        otpHash,
        expiresAt,
        purpose: 'LOGIN',
      },
    });

    if (this.configService.get<string>('app.env') !== 'production') {
      this.logger.debug(`Local OTP issued for ******${phone.slice(-4)}`);
    }

    return otp;
  }

  private async verifyOtpWithRedis(phone: string, otp: string): Promise<void> {
    const client = this.redisService.getClient();
    const attemptsKey = `${OTP_ATTEMPTS_PREFIX}${phone}`;

    const attempts = parseInt((await client.get(attemptsKey)) ?? '0', 10);
    if (attempts >= OTP_MAX_VERIFY_ATTEMPTS) {
      throw new HttpException(
        'Maximum OTP verification attempts exceeded. Please request a new OTP.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const storedHash = await client.get(`${OTP_REDIS_PREFIX}${phone}`);
    if (!storedHash) {
      throw new BadRequestException(
        'OTP expired or not found. Please request a new OTP.',
      );
    }

    const isValid = await bcrypt.compare(otp, storedHash);
    if (!isValid) {
      await client.incr(attemptsKey);
      await client.expire(attemptsKey, this.getExpirySeconds());
      throw new BadRequestException('Invalid OTP. Please try again.');
    }

    await client.del(`${OTP_REDIS_PREFIX}${phone}`);
    await client.del(attemptsKey);

    await this.prisma.otpRecord.updateMany({
      where: {
        phone,
        isUsed: false,
        expiresAt: { gte: new Date() },
      },
      data: { isUsed: true },
    });
  }

  private async verifyOtpWithDatabase(
    phone: string,
    otp: string,
  ): Promise<void> {
    const record = await this.prisma.otpRecord.findFirst({
      where: {
        phone,
        purpose: 'LOGIN',
        isUsed: false,
        expiresAt: { gte: new Date() },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!record) {
      throw new BadRequestException(
        'OTP expired or not found. Please request a new OTP.',
      );
    }

    if (record.attempts >= OTP_MAX_VERIFY_ATTEMPTS) {
      throw new HttpException(
        'Maximum OTP verification attempts exceeded. Please request a new OTP.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const isValid = await bcrypt.compare(otp, record.otpHash);
    if (!isValid) {
      await this.prisma.otpRecord.update({
        where: { id: record.id },
        data: { attempts: { increment: 1 } },
      });
      throw new BadRequestException('Invalid OTP. Please try again.');
    }

    await this.prisma.otpRecord.update({
      where: { id: record.id },
      data: { isUsed: true },
    });
  }

  private async enforceRedisRateLimit(phone: string): Promise<void> {
    const client = this.redisService.getClient();
    const key = `${OTP_RATE_PREFIX}${phone}`;
    const count = await client.incr(key);

    if (count === 1) {
      await client.expire(key, OTP_RATE_LIMIT_WINDOW_SECONDS);
    }

    if (count > OTP_MAX_SENDS_PER_WINDOW) {
      throw new HttpException(
        'Too many OTP requests. Please wait before requesting again.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /**
   * Local OTP generation. Bypass returns a fixed code only when MSG91 is off
   * and OTP_DEV_BYPASS_ENABLED is not false.
   */
  private generateOtp(): string {
    if (this.isDevBypassEnabled()) {
      return this.getDevBypassCode();
    }

    return Array.from({ length: OTP_LENGTH }, () =>
      Math.floor(Math.random() * 10).toString(),
    ).join('');
  }

  private shouldExposeLocalOtp(): boolean {
    return (
      !this.msg91OtpService.isEnabled() &&
      this.configService.get<string>('app.env') !== 'production'
    );
  }

  private getPlayReviewConfig(): PlayReviewOtpConfig {
    return resolvePlayReviewOtpConfig({
      enabled: this.configService.get<boolean>('otp.playReviewEnabled') === true,
      mobile: this.configService.get<string>('otp.playReviewMobile') ?? '',
      otp: this.configService.get<string>('otp.playReviewOtp') ?? '',
    });
  }

  private isPlayReviewPhone(phone: string): boolean {
    return isPlayReviewMobile(phone, this.getPlayReviewConfig());
  }

  private isDevBypassEnabled(): boolean {
    // When MSG91 is live, always verify through the provider — never accept a fixed code.
    if (this.msg91OtpService.isEnabled()) {
      return false;
    }

    return this.configService.get<boolean>('otp.devBypassEnabled') === true;
  }

  private getDevBypassCode(): string {
    return this.configService.get<string>('otp.devBypassCode') ?? '123456';
  }

  private isDevBypassOtp(otp: string): boolean {
    return this.isDevBypassEnabled() && otp === this.getDevBypassCode();
  }

  private getExpirySeconds(): number {
    if (this.msg91OtpService.isEnabled()) {
      return this.msg91OtpService.getExpirySeconds();
    }
    return (
      this.configService.get<number>('otp.expirySeconds') ?? OTP_TTL_SECONDS
    );
  }

  private getResendCooldownSeconds(): number {
    if (this.msg91OtpService.isEnabled()) {
      return this.msg91OtpService.getResendCooldownSeconds();
    }
    return (
      this.configService.get<number>('otp.resendCooldownSeconds') ??
      OTP_RESEND_COOLDOWN_SECONDS
    );
  }
}
