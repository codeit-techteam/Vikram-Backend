import { classifyMsg91Failure } from './msg91-otp.errors';

describe('classifyMsg91Failure', () => {
  it('classifies auth failures', () => {
    expect(classifyMsg91Failure('Invalid authkey', '201')).toBe('auth');
    expect(classifyMsg91Failure('Auth Key missing')).toBe('auth');
  });

  it('classifies template failures', () => {
    expect(
      classifyMsg91Failure('The provided flow ID or template ID is invalid.'),
    ).toBe('template');
  });

  it('classifies OTP mismatch and expiry', () => {
    expect(classifyMsg91Failure('OTP not match')).toBe('invalid_otp');
    expect(classifyMsg91Failure('OTP expired')).toBe('expired_otp');
  });

  it('classifies rate limits', () => {
    expect(classifyMsg91Failure('Too many requests, limit exceeded')).toBe(
      'rate_limit',
    );
  });
});
