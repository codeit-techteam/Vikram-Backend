export const OTP_REDIS_PREFIX = 'otp:';
export const OTP_RATE_PREFIX = 'otp:rate:';
export const OTP_ATTEMPTS_PREFIX = 'otp:attempts:';
export const LOGIN_ATTEMPTS_PREFIX = 'auth:login_attempts:';

export const OTP_TTL_SECONDS = 300;
export const OTP_RESEND_COOLDOWN_SECONDS = 30;
export const OTP_RATE_LIMIT_WINDOW_SECONDS = 900;
export const OTP_MAX_SENDS_PER_WINDOW = 5;
export const OTP_MAX_IP_SENDS_PER_WINDOW = 20;
export const OTP_MAX_VERIFY_ATTEMPTS = 5;
export const OTP_LENGTH = 6;
export const LOGIN_MAX_ATTEMPTS = 5;
export const LOGIN_ATTEMPTS_TTL_SECONDS = 900;

/** Placeholder hash when OTP is issued/verified by MSG91 (never store plaintext OTP). */
export const MSG91_OTP_HASH_PLACEHOLDER = 'msg91-provider-managed';

/** Placeholder hash when OTP is managed by Play Store reviewer fixed-OTP flow. */
export const PLAY_REVIEW_OTP_HASH_PLACEHOLDER = 'play-review-fixed-otp';
