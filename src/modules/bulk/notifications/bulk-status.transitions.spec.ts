jest.mock('../../../../generated/prisma/client', () => ({
  BulkEnquiryStatus: {
    NEW: 'NEW',
    ASSIGNED: 'ASSIGNED',
    CONTACTED: 'CONTACTED',
    IN_PROGRESS: 'IN_PROGRESS',
    QUOTE_PREPARED: 'QUOTE_PREPARED',
    QUOTE_SENT: 'QUOTE_SENT',
    QUOTED: 'QUOTED',
    NEGOTIATION: 'NEGOTIATION',
    CONVERTED: 'CONVERTED',
    ORDER_CREATED: 'ORDER_CREATED',
    COMPLETED: 'COMPLETED',
    REJECTED: 'REJECTED',
    CANCELLED: 'CANCELLED',
    EXPIRED: 'EXPIRED',
  },
}));

import { BulkEnquiryStatus } from '../../../../generated/prisma/client';
import {
  allowedBulkStatusTransitions,
  canTransitionBulkStatus,
} from './bulk-status.transitions';

describe('bulk enquiry status transitions', () => {
  it('lets a new enquiry be assigned and does not reopen a cancelled enquiry', () => {
    expect(
      canTransitionBulkStatus(
        BulkEnquiryStatus.NEW,
        BulkEnquiryStatus.ASSIGNED,
      ),
    ).toBe(true);
    expect(
      canTransitionBulkStatus(
        BulkEnquiryStatus.CANCELLED,
        BulkEnquiryStatus.NEW,
      ),
    ).toBe(false);
    expect(allowedBulkStatusTransitions(BulkEnquiryStatus.COMPLETED)).toEqual(
      [],
    );
  });

  it('allows quoting and completion from the active pipeline', () => {
    expect(
      canTransitionBulkStatus(
        BulkEnquiryStatus.ASSIGNED,
        BulkEnquiryStatus.QUOTED,
      ),
    ).toBe(true);
    expect(
      canTransitionBulkStatus(
        BulkEnquiryStatus.QUOTED,
        BulkEnquiryStatus.COMPLETED,
      ),
    ).toBe(true);
    expect(
      canTransitionBulkStatus(
        BulkEnquiryStatus.NEW,
        BulkEnquiryStatus.ORDER_CREATED,
      ),
    ).toBe(false);
  });
});
