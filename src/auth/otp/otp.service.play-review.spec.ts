jest.mock('../../common/database/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

jest.mock('../../common/database/redis.service', () => ({
  RedisService: class RedisService {},
}));

jest.mock('./msg91/msg91-otp.service', () => ({
  Msg91OtpService: class Msg91OtpService {},
}));

import { BadRequestException, HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OtpService } from './otp.service';
import { OTP_MAX_VERIFY_ATTEMPTS } from './otp.constants';

describe('OtpService play review flow', () => {
  const reviewerPhone = '+917980711389';
  const otherPhone = '+919876543210';

  let otpService: OtpService;
  let prisma: {
    otpRecord: {
      updateMany: jest.Mock;
      create: jest.Mock;
      findFirst: jest.Mock;
      update: jest.Mock;
    };
  };
  let msg91OtpService: {
    isEnabled: jest.Mock;
    sendOtp: jest.Mock;
    verifyOtp: jest.Mock;
    getExpirySeconds: jest.Mock;
    getResendCooldownSeconds: jest.Mock;
  };
  let configValues: Record<string, unknown>;

  beforeEach(() => {
    configValues = {
      'otp.playReviewEnabled': true,
      'otp.playReviewMobile': '7980711389',
      'otp.playReviewOtp': '123456',
      'otp.devBypassEnabled': false,
      'otp.devBypassCode': '123456',
      'otp.expirySeconds': 300,
      'otp.resendCooldownSeconds': 30,
      'app.env': 'production',
    };

    prisma = {
      otpRecord: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        create: jest.fn().mockResolvedValue({ id: 'otp-1' }),
        findFirst: jest.fn(),
        update: jest.fn().mockResolvedValue({}),
      },
    };

    msg91OtpService = {
      isEnabled: jest.fn().mockReturnValue(true),
      sendOtp: jest.fn(),
      verifyOtp: jest.fn(),
      getExpirySeconds: jest.fn().mockReturnValue(300),
      getResendCooldownSeconds: jest.fn().mockReturnValue(30),
    };

    const configService = {
      get: jest.fn((key: string) => configValues[key]),
    } as unknown as ConfigService;

    otpService = new OtpService(
      { isEnabled: () => false } as never,
      prisma as never,
      configService,
      msg91OtpService as never,
    );
  });

  it('TEST 1: skips MSG91 for the configured reviewer number on send', async () => {
    const result = await otpService.sendOtp(reviewerPhone);

    expect(msg91OtpService.sendOtp).not.toHaveBeenCalled();
    expect(prisma.otpRecord.create).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      expiresIn: 300,
      resendAvailableIn: 30,
    });
    expect(result).not.toHaveProperty('otp');
  });

  it('TEST 2: verifies fixed reviewer OTP successfully', async () => {
    await otpService.sendOtp(reviewerPhone);
    prisma.otpRecord.findFirst.mockResolvedValue({
      id: 'otp-1',
      attempts: 0,
    });

    await expect(
      otpService.verifyOtp(reviewerPhone, '123456'),
    ).resolves.toBeUndefined();

    expect(msg91OtpService.verifyOtp).not.toHaveBeenCalled();
    expect(prisma.otpRecord.update).toHaveBeenCalledWith({
      where: { id: 'otp-1' },
      data: { isUsed: true },
    });
  });

  it('TEST 3: rejects incorrect reviewer OTP', async () => {
    prisma.otpRecord.findFirst.mockResolvedValue({
      id: 'otp-1',
      attempts: 0,
    });

    await expect(
      otpService.verifyOtp(reviewerPhone, '000000'),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(prisma.otpRecord.update).toHaveBeenCalledWith({
      where: { id: 'otp-1' },
      data: { attempts: { increment: 1 } },
    });
  });

  it('TEST 4: sends MSG91 OTP for non-reviewer numbers', async () => {
    msg91OtpService.sendOtp.mockResolvedValue({ requestId: 'req-1' });

    await otpService.sendOtp(otherPhone);

    expect(msg91OtpService.sendOtp).toHaveBeenCalledWith(otherPhone);
  });

  it('TEST 5: does not accept fixed OTP for ordinary customers', async () => {
    prisma.otpRecord.findFirst.mockResolvedValue({
      id: 'otp-2',
      attempts: 0,
    });
    msg91OtpService.verifyOtp.mockRejectedValue(
      new BadRequestException('Invalid OTP. Please try again.'),
    );

    await expect(
      otpService.verifyOtp(otherPhone, '123456'),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(msg91OtpService.verifyOtp).toHaveBeenCalledWith(
      otherPhone,
      '123456',
    );
  });

  it('TEST 7: uses MSG91 for reviewer when play review feature is disabled', async () => {
    configValues['otp.playReviewEnabled'] = false;
    msg91OtpService.sendOtp.mockResolvedValue({ requestId: 'req-2' });

    await otpService.sendOtp(reviewerPhone);

    expect(msg91OtpService.sendOtp).toHaveBeenCalledWith(reviewerPhone);
  });

  it('TEST 8: rate-limits excessive reviewer verification attempts', async () => {
    prisma.otpRecord.findFirst.mockResolvedValue({
      id: 'otp-1',
      attempts: 0,
    });

    for (let i = 0; i < OTP_MAX_VERIFY_ATTEMPTS; i += 1) {
      await expect(
        otpService.verifyOtp(reviewerPhone, '000000'),
      ).rejects.toBeInstanceOf(BadRequestException);
    }

    await expect(
      otpService.verifyOtp(reviewerPhone, '123456'),
    ).rejects.toBeInstanceOf(HttpException);
  });

  it('TEST 10: verifies against env OTP after restart (DB session + env code)', async () => {
    prisma.otpRecord.findFirst.mockResolvedValue({
      id: 'otp-persisted',
      attempts: 0,
    });

    await expect(
      otpService.verifyOtp(reviewerPhone, '123456'),
    ).resolves.toBeUndefined();
  });

  it('does not block reviewer send after many attempts in the rolling window', async () => {
    jest.useFakeTimers();
    try {
      for (let i = 0; i < 8; i += 1) {
        await expect(otpService.sendOtp(reviewerPhone)).resolves.toMatchObject({
          expiresIn: 300,
        });
        jest.advanceTimersByTime(31_000);
      }
    } finally {
      jest.useRealTimers();
    }
    expect(msg91OtpService.sendOtp).not.toHaveBeenCalled();
  });
});
