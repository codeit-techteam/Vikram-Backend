import { HttpException, HttpStatus } from '@nestjs/common';
import type { Msg91FailureKind } from './msg91-otp.types';

const USER_MESSAGES: Record<Msg91FailureKind, string> = {
  auth: 'SMS service is temporarily unavailable. Please try again later.',
  template: 'SMS service is temporarily unavailable. Please try again later.',
  sender: 'SMS service is temporarily unavailable. Please try again later.',
  dlt: 'Unable to deliver OTP to this number. Please try again later.',
  rate_limit: 'Too many OTP requests. Please wait before trying again.',
  invalid_otp: 'Invalid OTP. Please try again.',
  expired_otp: 'OTP expired. Please request a new OTP.',
  timeout: 'SMS service timed out. Please try again.',
  network: 'Unable to reach SMS service. Please try again.',
  delivery: 'Unable to send OTP right now. Please try again.',
  unknown: 'Unable to send OTP right now. Please try again.',
};

export class Msg91OtpException extends HttpException {
  readonly kind: Msg91FailureKind;
  readonly providerMessage?: string;

  constructor(
    kind: Msg91FailureKind,
    options?: {
      status?: HttpStatus;
      providerMessage?: string;
      userMessage?: string;
    },
  ) {
    const status =
      options?.status ??
      (kind === 'rate_limit'
        ? HttpStatus.TOO_MANY_REQUESTS
        : kind === 'invalid_otp' || kind === 'expired_otp'
          ? HttpStatus.BAD_REQUEST
          : HttpStatus.BAD_GATEWAY);

    super(
      {
        success: false,
        message: options?.userMessage ?? USER_MESSAGES[kind],
        code: `MSG91_${kind.toUpperCase()}`,
        retryable:
          kind === 'timeout' ||
          kind === 'network' ||
          kind === 'delivery' ||
          kind === 'rate_limit' ||
          kind === 'unknown',
      },
      status,
    );

    this.kind = kind;
    this.providerMessage = options?.providerMessage;
  }
}

export function classifyMsg91Failure(
  message: string | undefined,
  code?: string | number,
): Msg91FailureKind {
  const normalized = (message ?? '').toLowerCase();
  const codeStr = code != null ? String(code) : '';

  if (
    normalized.includes('auth key') ||
    normalized.includes('authkey') ||
    normalized.includes('invalid auth') ||
    codeStr === '201'
  ) {
    return 'auth';
  }

  if (
    normalized.includes('template') ||
    normalized.includes('flow id') ||
    normalized.includes('flowid')
  ) {
    return 'template';
  }

  if (normalized.includes('sender')) {
    return 'sender';
  }

  if (
    normalized.includes('dlt') ||
    normalized.includes('blacklist') ||
    normalized.includes('blocked')
  ) {
    return 'dlt';
  }

  if (
    normalized.includes('limit') ||
    normalized.includes('too many') ||
    normalized.includes('exceed')
  ) {
    return 'rate_limit';
  }

  if (
    normalized.includes('otp expired') ||
    normalized.includes('expired')
  ) {
    return 'expired_otp';
  }

  if (
    normalized.includes('otp not match') ||
    normalized.includes('not match') ||
    normalized.includes('invalid otp') ||
    normalized.includes('already verified') ||
    normalized.includes('otp verified already')
  ) {
    return 'invalid_otp';
  }

  return 'unknown';
}
