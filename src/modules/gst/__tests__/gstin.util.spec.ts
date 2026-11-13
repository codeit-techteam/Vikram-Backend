import {
  normalizeGstin,
  validateGstinFormat,
} from '../utils/gstin.util';

describe('validateGstinFormat', () => {
  it('rejects empty', () => {
    const result = validateGstinFormat('');
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('EMPTY');
  });

  it('rejects wrong length', () => {
    const result = validateGstinFormat('27AAACR5055K1Z');
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('LENGTH');
  });

  it('rejects invalid format', () => {
    const result = validateGstinFormat('27AAACR5055K1A5');
    expect(result.valid).toBe(false);
  });

  it('rejects invalid state code', () => {
    // 99 is not a valid GST state code
    const result = validateGstinFormat('99AAACR5055K1Z5');
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('STATE_CODE');
  });

  it('normalizes lowercase and whitespace', () => {
    expect(normalizeGstin(' 27aaacr5055k1z7 ')).toBe('27AAACR5055K1Z7');
  });

  it('accepts a checksum-valid GSTIN', () => {
    // Known valid sample used across Indian GST docs / calculators
    const gstin = '27AAPFU0939F1ZV';
    const result = validateGstinFormat(gstin);
    expect(result.valid).toBe(true);
    expect(result.stateCode).toBe('27');
    expect(result.pan).toBe('AAPFU0939F');
    expect(result.stateName).toBe('Maharashtra');
  });

  it('rejects bad checksum even when format matches regex', () => {
    const result = validateGstinFormat('27AAPFU0939F1Z0');
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('CHECKSUM');
  });
});
