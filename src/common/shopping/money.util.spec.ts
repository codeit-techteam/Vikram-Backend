import { toMoney } from './pricing.util';

describe('decimal-safe money rounding', () => {
  it('keeps paise instead of rounding invoice totals to whole rupees', () => {
    expect(toMoney(1 + 1 * 0.18)).toBe(1.18);
    expect(toMoney(2.184)).toBe(2.18);
  });
});
