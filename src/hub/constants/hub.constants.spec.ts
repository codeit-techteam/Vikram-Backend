import { PENDING_DISPATCH_STATUSES } from './hub.constants';

describe('PENDING_DISPATCH_STATUSES', () => {
  it('includes accepted hub orders so Dispatch Planning stays in sync with Orders', () => {
    expect(PENDING_DISPATCH_STATUSES).toEqual(
      expect.arrayContaining([
        'ACCEPTED_BY_HUB',
        'PICKING',
        'PACKED',
        'READY_FOR_DISPATCH',
      ]),
    );
    expect(PENDING_DISPATCH_STATUSES).not.toContain('HUB_ASSIGNED');
    expect(PENDING_DISPATCH_STATUSES).not.toContain('OUT_FOR_DELIVERY');
    expect(PENDING_DISPATCH_STATUSES).not.toContain('DELIVERED');
  });
});
