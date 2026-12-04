import { maskEmail, maskIndianMobile } from './bulk-notification.phone';

export interface NotificationAttemptView {
  id: string;
  attemptNumber: number;
  outcome: string;
  httpStatus: number | null;
  providerMessageId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface NotificationView {
  id: string;
  channel: string;
  recipientMasked: string;
  recipient?: string;
  recipientName: string | null;
  campaignName: string | null;
  templateName: string | null;
  status: string;
  providerMessageId: string | null;
  attemptCount: number;
  lastAttemptAt: string | null;
  acceptedAt: string | null;
  deliveredAt: string | null;
  readAt: string | null;
  failureCode: string | null;
  failureReason: string | null;
  permanentFailure: boolean;
  /** True only after a verified provider delivery or read callback. */
  deliveryConfirmed: boolean;
  retryable: boolean;
  /** Authorised resend of a provider-accepted message. Creates a new job. */
  resendable: boolean;
  attempts: NotificationAttemptView[];
  createdAt: string;
  updatedAt: string;
}

type AttemptRow = {
  id: string;
  attemptNumber: number;
  outcome: string;
  httpStatus: number | null;
  providerMessageId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: Date;
};

export type NotificationRow = {
  id: string;
  channel: string;
  recipient: string;
  recipientNameSnapshot?: string | null;
  campaignName: string | null;
  templateName: string | null;
  status: string;
  providerMessageId: string | null;
  attemptCount: number;
  lastAttemptAt: Date | null;
  acceptedAt: Date | null;
  deliveredAt: Date | null;
  readAt: Date | null;
  failureCode: string | null;
  failureReason: string | null;
  permanentFailure: boolean;
  createdAt: Date;
  updatedAt: Date;
  attempts?: AttemptRow[];
};

const ACCEPTED_OR_LATER = new Set([
  'ACCEPTED',
  'SENT',
  'DELIVERED',
  'READ',
]);

function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

export function presentNotification(
  row: NotificationRow,
  revealRecipient: boolean,
): NotificationView {
  const masked =
    row.channel === 'EMAIL'
      ? maskEmail(row.recipient === 'CONFIG_MISSING' ? null : row.recipient)
      : row.recipient === 'CONFIG_MISSING'
        ? 'Not configured'
        : maskIndianMobile(row.recipient);

  const deliveryConfirmed = row.status === 'DELIVERED' || row.status === 'READ';
  const retryable =
    row.recipient !== 'CONFIG_MISSING' &&
    !ACCEPTED_OR_LATER.has(row.status) &&
    row.status !== 'PROCESSING';
  const resendable =
    row.recipient !== 'CONFIG_MISSING' && ACCEPTED_OR_LATER.has(row.status);

  return {
    id: row.id,
    channel: row.channel,
    recipientMasked: masked,
    recipientName: row.recipientNameSnapshot ?? null,
    ...(revealRecipient && row.recipient !== 'CONFIG_MISSING'
      ? { recipient: row.recipient }
      : {}),
    campaignName: row.campaignName,
    templateName: row.templateName,
    status: row.status,
    providerMessageId: row.providerMessageId,
    attemptCount: row.attemptCount,
    lastAttemptAt: iso(row.lastAttemptAt),
    acceptedAt: iso(row.acceptedAt),
    deliveredAt: iso(row.deliveredAt),
    readAt: iso(row.readAt),
    failureCode: row.failureCode,
    failureReason: row.failureReason,
    permanentFailure: row.permanentFailure,
    deliveryConfirmed,
    retryable,
    resendable,
    attempts: (row.attempts ?? []).map((attempt) => ({
      id: attempt.id,
      attemptNumber: attempt.attemptNumber,
      outcome: attempt.outcome,
      httpStatus: attempt.httpStatus,
      providerMessageId: attempt.providerMessageId,
      errorCode: attempt.errorCode,
      errorMessage: attempt.errorMessage,
      createdAt: attempt.createdAt.toISOString(),
    })),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function rollupWhatsappStatus(rows: Array<{ channel: string; status: string; failureCode: string | null }>): string {
  const whatsapp = rows.filter(
    (row) => row.channel === 'WHATSAPP' && row.failureCode !== 'SUPERSEDED',
  );
  if (!whatsapp.length) return 'NONE';
  if (whatsapp.every((row) => row.failureCode === 'CONFIG_INCOMPLETE')) {
    return 'CONFIG_INCOMPLETE';
  }
  const statuses = new Set(whatsapp.map((row) => row.status));
  if (statuses.has('FAILED')) return 'FAILED';
  if (statuses.has('RETRYING')) return 'RETRYING';
  if (statuses.has('PROCESSING')) return 'PROCESSING';
  if (statuses.has('PENDING')) return 'PENDING';
  if (whatsapp.every((row) => row.status === 'READ')) return 'READ';
  if (
    whatsapp.every((row) => row.status === 'DELIVERED' || row.status === 'READ')
  ) {
    return 'DELIVERED';
  }
  if (
    whatsapp.every((row) =>
      ['SENT', 'DELIVERED', 'READ'].includes(row.status),
    )
  ) {
    return 'SENT';
  }
  if (
    whatsapp.every((row) =>
      ['ACCEPTED', 'SENT', 'DELIVERED', 'READ'].includes(row.status),
    )
  ) {
    return 'ACCEPTED';
  }
  return whatsapp[0]?.status ?? 'NONE';
}

export function backoffDelayMs(attemptCount: number): number {
  const steps = [30_000, 120_000, 480_000, 1_800_000];
  const index = Math.min(Math.max(attemptCount - 1, 0), steps.length - 1);
  return steps[index] ?? 1_800_000;
}
