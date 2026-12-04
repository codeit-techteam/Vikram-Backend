const INDIAN_MOBILE = /^[6-9]\d{9}$/;

/**
 * AiSensy campaign API accepts Indian numbers with country code.
 * Official examples use both +91… and 91XXXXXXXXXX. The confirmed
 * Bajriwala test and sender config use digits with country code.
 */
export function normalizeIndianWhatsappDestination(
  input?: string | null,
): string | null {
  if (!input) return null;
  const digits = input.replace(/\D/g, '');
  if (!digits) return null;

  let national = digits;
  if (national.length === 12 && national.startsWith('91')) {
    national = national.slice(2);
  } else if (national.length === 11 && national.startsWith('0')) {
    national = national.slice(1);
  }

  if (!INDIAN_MOBILE.test(national)) return null;
  return `91${national}`;
}

export function maskIndianMobile(input?: string | null): string {
  const normalized = normalizeIndianWhatsappDestination(input) ?? '';
  const digits = (normalized || (input ?? '').replace(/\D/g, '')).slice(-10);
  if (digits.length < 4) return '••••';
  return `••••••${digits.slice(-4)}`;
}

const COUNTRY_CODE_PATTERN = /^\+?[1-9]\d{0,2}$/;

export interface NormalizedWhatsappNumber {
  countryCode: string;
  nationalNumber: string;
  /** Digits only, with country code. This is the AiSensy destination. */
  normalized: string;
  display: string;
}

export function isSameWhatsappDestination(
  left?: string | null,
  right?: string | null,
): boolean {
  const a = (left ?? '').replace(/\D/g, '');
  const b = (right ?? '').replace(/\D/g, '');
  return a.length >= 8 && a === b;
}

export function normalizeWhatsappNumber(input: {
  countryCode?: string | null;
  phoneNumber?: string | null;
}):
  | { ok: true; phone: NormalizedWhatsappNumber }
  | { ok: false; message: string } {
  const rawCountry = (input.countryCode ?? '').trim();
  const rawPhone = (input.phoneNumber ?? '').trim();
  if (!rawCountry) {
    return { ok: false, message: 'Country code is required' };
  }
  if (!COUNTRY_CODE_PATTERN.test(rawCountry)) {
    return { ok: false, message: 'Country code is invalid' };
  }

  const countryDigits = rawCountry.replace(/\D/g, '');
  if (countryDigits.length < 1 || countryDigits.length > 3) {
    return { ok: false, message: 'Country code is invalid' };
  }

  let national = rawPhone.replace(/\D/g, '');
  if (!national) {
    return { ok: false, message: 'WhatsApp mobile number is required' };
  }
  if (
    national.startsWith(countryDigits) &&
    national.length > countryDigits.length + 5
  ) {
    national = national.slice(countryDigits.length);
  }
  if (countryDigits === '91' && national.startsWith('0')) {
    national = national.replace(/^0+/, '');
  }

  if (countryDigits === '91') {
    if (!INDIAN_MOBILE.test(national)) {
      return {
        ok: false,
        message: 'Enter a valid 10-digit Indian mobile number',
      };
    }
  } else if (national.length < 6 || national.length > 12) {
    return {
      ok: false,
      message: 'Enter a valid mobile number for the selected country',
    };
  }

  const normalized = `${countryDigits}${national}`;
  if (normalized.length < 8 || normalized.length > 15) {
    return { ok: false, message: 'Enter a valid international phone number' };
  }

  const countryCode = `+${countryDigits}`;
  const display =
    countryDigits === '91' && national.length === 10
      ? `+91 ${national.slice(0, 5)} ${national.slice(5)}`
      : `${countryCode} ${national}`;

  return {
    ok: true,
    phone: {
      countryCode,
      nationalNumber: national,
      normalized,
      display,
    },
  };
}

export function parseRecipientList(raw?: string | null): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const recipients: string[] = [];
  for (const part of raw.split(/[,;\n]/)) {
    const normalized = normalizeIndianWhatsappDestination(part);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    recipients.push(normalized);
  }
  return recipients;
}

export function parseEmailList(raw?: string | null): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const emails: string[] = [];
  for (const part of raw.split(/[,;\n]/)) {
    const email = part.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || seen.has(email)) continue;
    seen.add(email);
    emails.push(email);
  }
  return emails;
}

export function maskEmail(email?: string | null): string {
  if (!email) return '••••';
  const [local, domain] = email.split('@');
  if (!domain) return '••••';
  const visible = local.slice(0, 1);
  return `${visible}•••@${domain}`;
}
