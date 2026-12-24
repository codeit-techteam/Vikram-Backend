import {
  createInvoiceVerificationToken,
  parseInvoiceVerificationToken,
} from './invoice-verification.util';

describe('invoice verification token', () => {
  const secret = 'test-invoice-secret';
  const invoiceId = '11111111-1111-1111-1111-111111111111';

  it('round-trips a signed token without embedding customer data', () => {
    const token = createInvoiceVerificationToken(invoiceId, secret);
    expect(token.split('.')).toHaveLength(3);
    expect(token).not.toMatch(/phone|address|gstin/i);
    expect(parseInvoiceVerificationToken(token, secret)).toEqual({ invoiceId });
  });

  it('rejects a tampered token', () => {
    const token = createInvoiceVerificationToken(invoiceId, secret);
    const tampered = `${token.slice(0, -2)}aa`;
    expect(parseInvoiceVerificationToken(tampered, secret)).toBeNull();
  });
});
