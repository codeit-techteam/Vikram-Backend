import { isUuid } from './record-id.util';

describe('record id helpers', () => {
  it('accepts canonical UUIDs', () => {
    expect(isUuid('6a511350-6bed-43b8-a62b-99dc7b93c2a8')).toBe(true);
  });

  it('rejects dispatch numbers, order numbers, and empty values', () => {
    expect(isUuid('DSP-TEST')).toBe(false);
    expect(isUuid('BJW-2026-000012')).toBe(false);
    expect(isUuid('WB12AB1234')).toBe(false);
    expect(isUuid('')).toBe(false);
    expect(isUuid(undefined)).toBe(false);
  });
});
