import { BadRequestException } from '@nestjs/common';
import { BulkEnquiryStatus } from '../../../../generated/prisma/client';

const TERMINAL: ReadonlySet<BulkEnquiryStatus> = new Set([
  BulkEnquiryStatus.COMPLETED,
  BulkEnquiryStatus.REJECTED,
  BulkEnquiryStatus.CANCELLED,
  BulkEnquiryStatus.EXPIRED,
]);

/**
 * Operational moves. Cancel, reject, expire and complete are allowed from
 * every non-terminal status so the existing admin actions keep working.
 * Closed enquiries cannot be reopened.
 */
const TRANSITIONS: Record<BulkEnquiryStatus, readonly BulkEnquiryStatus[]> = {
  [BulkEnquiryStatus.NEW]: [
    BulkEnquiryStatus.ASSIGNED,
    BulkEnquiryStatus.CONTACTED,
    BulkEnquiryStatus.IN_PROGRESS,
    BulkEnquiryStatus.QUOTE_PREPARED,
    BulkEnquiryStatus.QUOTED,
  ],
  [BulkEnquiryStatus.ASSIGNED]: [
    BulkEnquiryStatus.CONTACTED,
    BulkEnquiryStatus.IN_PROGRESS,
    BulkEnquiryStatus.QUOTE_PREPARED,
    BulkEnquiryStatus.QUOTE_SENT,
    BulkEnquiryStatus.QUOTED,
  ],
  [BulkEnquiryStatus.CONTACTED]: [
    BulkEnquiryStatus.ASSIGNED,
    BulkEnquiryStatus.IN_PROGRESS,
    BulkEnquiryStatus.QUOTE_PREPARED,
    BulkEnquiryStatus.QUOTE_SENT,
    BulkEnquiryStatus.QUOTED,
  ],
  [BulkEnquiryStatus.IN_PROGRESS]: [
    BulkEnquiryStatus.CONTACTED,
    BulkEnquiryStatus.QUOTE_PREPARED,
    BulkEnquiryStatus.QUOTE_SENT,
    BulkEnquiryStatus.QUOTED,
    BulkEnquiryStatus.NEGOTIATION,
    BulkEnquiryStatus.CONVERTED,
  ],
  [BulkEnquiryStatus.QUOTE_PREPARED]: [
    BulkEnquiryStatus.IN_PROGRESS,
    BulkEnquiryStatus.QUOTE_SENT,
    BulkEnquiryStatus.QUOTED,
    BulkEnquiryStatus.NEGOTIATION,
  ],
  [BulkEnquiryStatus.QUOTE_SENT]: [
    BulkEnquiryStatus.QUOTED,
    BulkEnquiryStatus.NEGOTIATION,
    BulkEnquiryStatus.CONVERTED,
  ],
  [BulkEnquiryStatus.QUOTED]: [
    BulkEnquiryStatus.QUOTE_SENT,
    BulkEnquiryStatus.NEGOTIATION,
    BulkEnquiryStatus.CONVERTED,
  ],
  [BulkEnquiryStatus.NEGOTIATION]: [
    BulkEnquiryStatus.QUOTED,
    BulkEnquiryStatus.CONVERTED,
  ],
  [BulkEnquiryStatus.CONVERTED]: [
    BulkEnquiryStatus.ORDER_CREATED,
    BulkEnquiryStatus.COMPLETED,
  ],
  [BulkEnquiryStatus.ORDER_CREATED]: [BulkEnquiryStatus.COMPLETED],
  [BulkEnquiryStatus.COMPLETED]: [],
  [BulkEnquiryStatus.REJECTED]: [],
  [BulkEnquiryStatus.CANCELLED]: [],
  [BulkEnquiryStatus.EXPIRED]: [],
};

const CLOSURES: readonly BulkEnquiryStatus[] = [
  BulkEnquiryStatus.CANCELLED,
  BulkEnquiryStatus.REJECTED,
  BulkEnquiryStatus.EXPIRED,
  BulkEnquiryStatus.COMPLETED,
];

export function allowedBulkStatusTransitions(
  from: BulkEnquiryStatus,
): BulkEnquiryStatus[] {
  if (TERMINAL.has(from)) return [];
  const next = new Set<BulkEnquiryStatus>(TRANSITIONS[from] ?? []);
  if (from !== BulkEnquiryStatus.CONVERTED && from !== BulkEnquiryStatus.ORDER_CREATED) {
    for (const status of CLOSURES) next.add(status);
  }
  next.delete(from);
  return [...next];
}

export function canTransitionBulkStatus(
  from: BulkEnquiryStatus,
  to: BulkEnquiryStatus,
): boolean {
  if (from === to) return true;
  return allowedBulkStatusTransitions(from).includes(to);
}

export function assertBulkStatusTransition(
  from: BulkEnquiryStatus,
  to: BulkEnquiryStatus,
): void {
  if (canTransitionBulkStatus(from, to)) return;
  const allowed = allowedBulkStatusTransitions(from);
  throw new BadRequestException(
    allowed.length
      ? `Cannot change bulk enquiry from ${from} to ${to}. Allowed: ${allowed.join(', ')}`
      : `Cannot change bulk enquiry from ${from}. This status is closed.`,
  );
}
