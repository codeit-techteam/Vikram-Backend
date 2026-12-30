import {
  estimateDispatchWeightTons,
  isDriverLicenseExpired,
  paymentBlocksDispatch,
} from './hub-dispatch.rules';

describe('hub-dispatch.rules', () => {
  it('blocks refunded payments', () => {
    expect(paymentBlocksDispatch('RAZORPAY', 'REFUNDED')).toMatch(/Refunded/);
  });

  it('requires completed Razorpay payment', () => {
    expect(paymentBlocksDispatch('RAZORPAY', 'PENDING')).toMatch(
      /Online payment/,
    );
    expect(paymentBlocksDispatch('RAZORPAY', 'PAID')).toBeNull();
  });

  it('allows cash orders that are still pending collection', () => {
    expect(paymentBlocksDispatch('CASH', 'PENDING')).toBeNull();
  });

  it('detects expired driver licences', () => {
    expect(isDriverLicenseExpired('2020-01-01', new Date('2026-12-26'))).toBe(
      true,
    );
    expect(isDriverLicenseExpired(null)).toBe(false);
  });

  it('estimates weight from kg items and delivery totals', () => {
    expect(
      estimateDispatchWeightTons({
        items: [{ quantity: 2500, unit: 'kg' }],
      }),
    ).toBe(2.5);
    expect(
      estimateDispatchWeightTons({
        items: [{ quantity: 1, unit: 'Nos' }],
        deliveryTotalWeightKg: 2500,
      }),
    ).toBe(2.5);
  });
});
