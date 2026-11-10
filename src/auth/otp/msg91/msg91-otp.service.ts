import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  classifyMsg91Failure,
  Msg91OtpException,
} from './msg91-otp.errors';
import type {
  Msg91ApiResponse,
  Msg91SendOtpResult,
  Msg91VerifyOtpResult,
} from './msg91-otp.types';

const MSG91_BASE_URL = 'https://control.msg91.com/api/v5';
const DEFAULT_TIMEOUT_MS = 12_000;

@Injectable()
export class Msg91OtpService {
  private readonly logger = new Logger(Msg91OtpService.name);

  constructor(private readonly configService: ConfigService) {}

  isEnabled(): boolean {
    return this.configService.get<boolean>('msg91.enabled') === true;
  }

  getExpirySeconds(): number {
    return this.configService.get<number>('msg91.otpExpirySeconds') ?? 300;
  }

  getResendCooldownSeconds(): number {
    return (
      this.configService.get<number>('msg91.otpResendCooldownSeconds') ?? 30
    );
  }

  getOtpLength(): number {
    return this.configService.get<number>('msg91.otpLength') ?? 6;
  }

  /**
   * MSG91 expects digits with country code and no leading '+', e.g. 919876543210.
   */
  toMsg91Mobile(normalizedPhone: string): string {
    const digits = normalizedPhone.replace(/\D/g, '');
    const countryCode =
      this.configService.get<string>('msg91.countryCode') ?? '91';

    if (digits.length === 10) {
      return `${countryCode}${digits}`;
    }

    if (digits.startsWith(countryCode) && digits.length >= 12) {
      return digits;
    }

    return digits;
  }

  async sendOtp(normalizedPhone: string): Promise<Msg91SendOtpResult> {
    this.assertConfigured();

    const authKey = this.requireAuthKey();
    const templateId = this.requireTemplateId();
    const mobile = this.toMsg91Mobile(normalizedPhone);
    const otpLength = this.getOtpLength();
    const otpExpiryMinutes = Math.max(
      1,
      Math.ceil(this.getExpirySeconds() / 60),
    );

    const params = new URLSearchParams({
      template_id: templateId,
      mobile,
      otp_length: String(otpLength),
      otp_expiry: String(otpExpiryMinutes),
      realTimeResponse: '1',
    });

    const senderId = this.configService.get<string>('msg91.senderId');
    if (senderId) {
      // Sender is bound to the MSG91 OTP template; included for audit visibility.
      params.set('sender', senderId);
    }

    const url = `${MSG91_BASE_URL}/otp?${params.toString()}`;

    this.logger.log(
      `MSG91 send OTP requested for ******${mobile.slice(-4)} (template=${templateId})`,
    );

    const response = await this.requestJson('POST', url, {
      authKey,
      body: {},
    });

    if (!this.isSuccess(response)) {
      const kind = classifyMsg91Failure(response.message, response.code);
      this.logger.warn(
        `MSG91 send OTP failed for ******${mobile.slice(-4)}: ${kind}`,
      );
      throw new Msg91OtpException(kind, {
        providerMessage: response.message,
      });
    }

    return { requestId: response.request_id ?? '' };
  }

  async verifyOtp(
    normalizedPhone: string,
    otp: string,
  ): Promise<Msg91VerifyOtpResult> {
    this.assertConfigured();

    const authKey = this.requireAuthKey();
    const mobile = this.toMsg91Mobile(normalizedPhone);
    const params = new URLSearchParams({
      mobile,
      otp,
    });
    const url = `${MSG91_BASE_URL}/otp/verify?${params.toString()}`;

    const response = await this.requestJson('GET', url, { authKey });

    if (!this.isSuccess(response)) {
      const kind = classifyMsg91Failure(response.message, response.code);
      this.logger.warn(
        `MSG91 verify OTP failed for ******${mobile.slice(-4)}: ${kind}`,
      );
      throw new Msg91OtpException(kind, {
        providerMessage: response.message,
        userMessage:
          kind === 'expired_otp'
            ? 'OTP expired. Please request a new OTP.'
            : kind === 'invalid_otp'
              ? 'Invalid OTP. Please try again.'
              : undefined,
      });
    }

    return { verified: true };
  }

  private assertConfigured(): void {
    if (!this.isEnabled()) {
      throw new Msg91OtpException('unknown', {
        userMessage: 'SMS OTP provider is not enabled.',
      });
    }
  }

  private requireAuthKey(): string {
    const authKey = this.configService.get<string>('msg91.authKey')?.trim();
    if (!authKey) {
      this.logger.error('MSG91_AUTH_KEY is missing while MSG91_ENABLED=true');
      throw new Msg91OtpException('auth');
    }
    return authKey;
  }

  private requireTemplateId(): string {
    const templateId = this.configService
      .get<string>('msg91.otpTemplateId')
      ?.trim();
    if (!templateId) {
      this.logger.error(
        'MSG91_OTP_TEMPLATE_ID is missing while MSG91_ENABLED=true',
      );
      throw new Msg91OtpException('template');
    }
    return templateId;
  }

  private isSuccess(response: Msg91ApiResponse): boolean {
    if (response.code != null && String(response.code) === '201') {
      return false;
    }
    return (response.type ?? '').toLowerCase() === 'success';
  }

  private async requestJson(
    method: 'GET' | 'POST',
    url: string,
    options: { authKey: string; body?: Record<string, unknown> },
  ): Promise<Msg91ApiResponse> {
    const timeoutMs =
      this.configService.get<number>('msg91.timeoutMs') ?? DEFAULT_TIMEOUT_MS;

    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          Accept: 'application/json',
          authkey: options.authKey,
          ...(method === 'POST'
            ? { 'Content-Type': 'application/json' }
            : {}),
        },
        body: method === 'POST' ? JSON.stringify(options.body ?? {}) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new Msg91OtpException('timeout');
      }
      this.logger.error(`MSG91 network error: ${String(error)}`);
      throw new Msg91OtpException('network');
    }

    let payload: Msg91ApiResponse = {};
    try {
      payload = (await response.json()) as Msg91ApiResponse;
    } catch {
      this.logger.error(
        `MSG91 returned non-JSON response (HTTP ${response.status})`,
      );
      throw new Msg91OtpException('unknown');
    }

    if (!response.ok && this.isSuccess(payload)) {
      // Prefer body semantics; fall through only when body is not a success.
    }

    if (!response.ok && !payload.type) {
      const kind = classifyMsg91Failure(payload.message, payload.code);
      throw new Msg91OtpException(kind === 'unknown' ? 'delivery' : kind, {
        providerMessage: payload.message,
      });
    }

    return payload;
  }
}
