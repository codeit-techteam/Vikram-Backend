export type AisensyCallbackStatus = 'SENT' | 'DELIVERED' | 'READ' | 'FAILED';

export interface AisensyCallbackParse {
  providerMessageId: string | null;
  status: AisensyCallbackStatus | null;
  failureReason: string | null;
}

const ID_KEYS = new Set([
  'submitted_message_id',
  'submittedmessageid',
  'messageid',
  'message_id',
  'wamid',
]);

const STATUS_KEYS = new Set([
  'status',
  'messagestatus',
  'deliverystatus',
  'event',
  'topic',
]);

function normalizeStatus(value: string): AisensyCallbackStatus | null {
  const token = value.trim().toLowerCase().replace(/[.\s-]+/g, '_');
  if (
    token === 'read' ||
    token === 'seen' ||
    token.endsWith('_read') ||
    token.endsWith('_seen')
  ) {
    return 'READ';
  }
  if (token === 'delivered' || token.endsWith('_delivered')) return 'DELIVERED';
  if (
    token === 'sent' ||
    token === 'accepted' ||
    token.endsWith('_sent')
  ) {
    return 'SENT';
  }
  if (
    token === 'failed' ||
    token === 'undelivered' ||
    token === 'error' ||
    token.endsWith('_failed')
  ) {
    return 'FAILED';
  }
  return null;
}

function walk(
  value: unknown,
  depth: number,
  found: { id: string | null; status: AisensyCallbackStatus | null; reason: string | null },
): void {
  if (depth > 5 || value == null) return;
  if (Array.isArray(value)) {
    for (const item of value) walk(item, depth + 1, found);
    return;
  }
  if (typeof value !== 'object') return;

  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    const normalizedKey = key.replace(/[_-]/g, '').toLowerCase();
    const compactKey = key.toLowerCase();
    if (
      !found.id &&
      (ID_KEYS.has(compactKey) || ID_KEYS.has(normalizedKey)) &&
      typeof nested === 'string' &&
      nested.trim()
    ) {
      found.id = nested.trim().slice(0, 200);
    }
    if (
      !found.status &&
      (STATUS_KEYS.has(compactKey) || STATUS_KEYS.has(normalizedKey)) &&
      typeof nested === 'string'
    ) {
      found.status = normalizeStatus(nested);
    }
    if (
      !found.reason &&
      /reason|error|failure/i.test(key) &&
      typeof nested === 'string' &&
      nested.trim()
    ) {
      found.reason = nested.trim().slice(0, 500);
    }
    if (nested && typeof nested === 'object') {
      walk(nested, depth + 1, found);
    }
  }
}

/**
 * AiSensy's public API campaign reference does not publish a delivery
 * webhook schema. This parser accepts the common message-id and status
 * fields and ignores anything it cannot identify.
 */
export function parseAisensyStatusCallback(body: unknown): AisensyCallbackParse {
  const found = {
    id: null as string | null,
    status: null as AisensyCallbackStatus | null,
    reason: null as string | null,
  };
  walk(body, 0, found);
  return {
    providerMessageId: found.id,
    status: found.status,
    failureReason: found.reason,
  };
}
