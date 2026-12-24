import {
  ALLOWED_REFUND_TRANSITIONS,
  EVIDENCE_REASONS,
} from './refunds.constants';

describe('refund workflow constants', () => {
  it('requires inspection path before money movement after a return', () => {
    expect(ALLOWED_REFUND_TRANSITIONS.RECEIVED).toContain('INSPECTED');
    expect(ALLOWED_REFUND_TRANSITIONS.INSPECTED).toContain('REFUND_INITIATED');
    expect(ALLOWED_REFUND_TRANSITIONS.REQUESTED).not.toContain('REFUNDED');
  });

  it('keeps damage and missing claims eligible for evidence', () => {
    expect(EVIDENCE_REASONS.has('ITEM_DAMAGED')).toBe(true);
    expect(EVIDENCE_REASONS.has('MISSING_QUANTITY')).toBe(true);
  });
});
