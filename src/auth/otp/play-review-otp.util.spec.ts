import {
  isPlayReviewMobile,
  resolvePlayReviewOtpConfig,
  safeEqualOtp,
} from './play-review-otp.util';

describe('play-review-otp.util', () => {
  const enabledConfig = resolvePlayReviewOtpConfig({
    enabled: true,
    mobile: '8240890242',
    otp: '123456',
  });

  it('normalizes reviewer mobile to E.164', () => {
    expect(enabledConfig.enabled).toBe(true);
    expect(enabledConfig.mobile).toBe('+918240890242');
    expect(enabledConfig.otp).toBe('123456');
  });

  it('disables matching when feature flag is off', () => {
    const config = resolvePlayReviewOtpConfig({
      enabled: false,
      mobile: '8240890242',
      otp: '123456',
    });
    expect(config.enabled).toBe(false);
    expect(isPlayReviewMobile('+918240890242', config)).toBe(false);
  });

  it('disables matching when mobile is missing', () => {
    const config = resolvePlayReviewOtpConfig({
      enabled: true,
      mobile: '',
      otp: '123456',
    });
    expect(config.enabled).toBe(false);
  });

  it('matches only the exact normalized reviewer number', () => {
    expect(isPlayReviewMobile('8240890242', enabledConfig)).toBe(true);
    expect(isPlayReviewMobile('+918240890242', enabledConfig)).toBe(true);
    expect(isPlayReviewMobile('918240890242', enabledConfig)).toBe(true);
    expect(isPlayReviewMobile('8240890243', enabledConfig)).toBe(false);
    expect(isPlayReviewMobile('240890242', enabledConfig)).toBe(false);
    expect(isPlayReviewMobile('08240890242', enabledConfig)).toBe(false);
  });

  it('compares OTPs safely', () => {
    expect(safeEqualOtp('123456', '123456')).toBe(true);
    expect(safeEqualOtp('123456', '654321')).toBe(false);
    expect(safeEqualOtp('12345', '123456')).toBe(false);
  });
});
