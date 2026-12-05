import { timingSafeEqual } from 'crypto';
import { normalizePhone } from '../../common/utils/phone.util';

export type PlayReviewOtpConfig = {
  enabled: boolean;
  mobile: string;
  otp: string;
};

/**
 * Resolve Play Store reviewer OTP config from environment-backed values.
 * Mobile is normalized to E.164; empty/invalid mobile disables matching.
 */
export function resolvePlayReviewOtpConfig(input: {
  enabled?: boolean;
  mobile?: string | null;
  otp?: string | null;
}): PlayReviewOtpConfig {
  const rawMobile = (input.mobile ?? '').trim();
  const mobile = rawMobile ? normalizePhone(rawMobile) : '';
  const otp = (input.otp ?? '').trim();

  return {
    enabled: input.enabled === true && mobile.length > 0 && otp.length > 0,
    mobile,
    otp,
  };
}

/** Exact E.164 match only — never partial. */
export function isPlayReviewMobile(
  phone: string,
  config: PlayReviewOtpConfig,
): boolean {
  if (!config.enabled) {
    return false;
  }

  return normalizePhone(phone) === config.mobile;
}

/** Constant-time OTP comparison to reduce timing side-channels. */
export function safeEqualOtp(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);

  if (a.length !== b.length) {
    return false;
  }

  return timingSafeEqual(a, b);
}
