import {
  calculateTaxBreakdown,
  isInterStateSupply,
} from './gst.util';

describe('GST place of supply', () => {
  it('uses CGST/SGST for intra-state supply', () => {
    expect(isInterStateSupply('Haryana', 'Haryana')).toBe(false);
    expect(calculateTaxBreakdown(1.18, false)).toEqual({
      cgst: 0.59,
      sgst: 0.59,
      igst: 0,
      isInterState: false,
    });
  });

  it('uses IGST for inter-state supply', () => {
    expect(isInterStateSupply('Haryana', 'Delhi')).toBe(true);
    expect(calculateTaxBreakdown(1.18, true)).toEqual({
      cgst: 0,
      sgst: 0,
      igst: 1.18,
      isInterState: true,
    });
  });

  it('keeps CGST + SGST equal to the original GST after remainder rounding', () => {
    const split = calculateTaxBreakdown(0.01, false);
    expect(split.cgst + split.sgst).toBe(0.01);
  });
});
