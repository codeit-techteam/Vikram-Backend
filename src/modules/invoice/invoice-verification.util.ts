import { createHmac, randomBytes, timingSafeEqual } from 'crypto';

export function createInvoiceVerificationToken(
  invoiceId: string,
  secret: string,
): string {
  const nonce = randomBytes(18).toString('base64url');
  const payload = `${invoiceId}.${nonce}`;
  const sig = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function parseInvoiceVerificationToken(
  token: string,
  secret: string,
): { invoiceId: string } | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [invoiceId, nonce, sig] = parts;
  if (!invoiceId || !nonce || !sig) return null;
  const payload = `${invoiceId}.${nonce}`;
  const expected = createHmac('sha256', secret)
    .update(payload)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return { invoiceId };
}
