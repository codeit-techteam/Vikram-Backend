export const DEFAULT_REFUND_REASONS = [
  { code: 'ITEM_DAMAGED', label: 'Item damaged' },
  { code: 'WRONG_PRODUCT', label: 'Wrong product delivered' },
  { code: 'MISSING_QUANTITY', label: 'Missing quantity' },
  { code: 'QUALITY_ISSUE', label: 'Product quality issue' },
  { code: 'INCORRECT_SPEC', label: 'Incorrect item or specification' },
  { code: 'ORDER_CANCELLED', label: 'Order cancelled' },
  { code: 'DELIVERY_ISSUE', label: 'Delivery issue' },
  { code: 'OTHER', label: 'Other' },
] as const;

export const EVIDENCE_REASONS = new Set([
  'ITEM_DAMAGED',
  'WRONG_PRODUCT',
  'QUALITY_ISSUE',
  'INCORRECT_SPEC',
  'MISSING_QUANTITY',
]);

export const OPEN_REFUND_STATUSES = [
  'REQUESTED',
  'UNDER_REVIEW',
  'INFO_REQUIRED',
  'APPROVED',
  'RETURN_REQUIRED',
  'PICKUP_SCHEDULED',
  'RECEIVED',
  'INSPECTED',
  'REFUND_INITIATED',
  'REFUND_PROCESSING',
  'ESCALATED',
] as const;

export const ALLOWED_REFUND_TRANSITIONS: Record<string, string[]> = {
  REQUESTED: [
    'UNDER_REVIEW',
    'INFO_REQUIRED',
    'APPROVED',
    'REJECTED',
    'ESCALATED',
    'CANCELLED',
  ],
  UNDER_REVIEW: [
    'INFO_REQUIRED',
    'APPROVED',
    'REJECTED',
    'ESCALATED',
    'CANCELLED',
  ],
  INFO_REQUIRED: [
    'UNDER_REVIEW',
    'APPROVED',
    'REJECTED',
    'ESCALATED',
    'CANCELLED',
  ],
  APPROVED: [
    'RETURN_REQUIRED',
    'REFUND_INITIATED',
    'REFUND_PROCESSING',
    'REPLACEMENT_APPROVED',
    'ESCALATED',
  ],
  RETURN_REQUIRED: ['PICKUP_SCHEDULED', 'RECEIVED', 'REJECTED', 'ESCALATED'],
  PICKUP_SCHEDULED: ['RECEIVED', 'ESCALATED'],
  RECEIVED: ['INSPECTED', 'ESCALATED'],
  INSPECTED: [
    'REFUND_INITIATED',
    'REFUND_PROCESSING',
    'REPLACEMENT_APPROVED',
    'REJECTED',
    'ESCALATED',
  ],
  REFUND_INITIATED: [
    'REFUND_PROCESSING',
    'REFUNDED',
    'PARTIALLY_REFUNDED',
    'FAILED',
  ],
  REFUND_PROCESSING: ['REFUNDED', 'PARTIALLY_REFUNDED', 'FAILED'],
  ESCALATED: ['UNDER_REVIEW', 'APPROVED', 'REJECTED', 'INFO_REQUIRED'],
  FAILED: ['REFUND_INITIATED', 'REFUND_PROCESSING', 'ESCALATED'],
};

export const TERMINAL_REFUND_STATUSES = [
  'REJECTED',
  'REFUNDED',
  'PARTIALLY_REFUNDED',
  'REPLACEMENT_APPROVED',
  'CANCELLED',
  'FAILED',
] as const;
