/**
 * Indian GSTIN format + checksum validation (local only).
 * A locally valid GSTIN is NOT considered provider-verified.
 */

/** Valid GST state codes (01–38, with known gaps). */
const VALID_STATE_CODES = new Set([
  '01', '02', '03', '04', '05', '06', '07', '08', '09', '10',
  '11', '12', '13', '14', '15', '16', '17', '18', '19', '20',
  '21', '22', '23', '24', '26', '27', '28', '29', '30', '31',
  '32', '33', '34', '35', '36', '37', '38',
]);

const STATE_NAMES: Record<string, string> = {
  '01': 'Jammu and Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  '10': 'Bihar',
  '11': 'Sikkim',
  '12': 'Arunachal Pradesh',
  '13': 'Nagaland',
  '14': 'Manipur',
  '15': 'Mizoram',
  '16': 'Tripura',
  '17': 'Meghalaya',
  '18': 'Assam',
  '19': 'West Bengal',
  '20': 'Jharkhand',
  '21': 'Odisha',
  '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh',
  '24': 'Gujarat',
  '26': 'Dadra and Nagar Haveli and Daman and Diu',
  '27': 'Maharashtra',
  '28': 'Andhra Pradesh',
  '29': 'Karnataka',
  '30': 'Goa',
  '31': 'Lakshadweep',
  '32': 'Kerala',
  '33': 'Tamil Nadu',
  '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands',
  '36': 'Telangana',
  '37': 'Andhra Pradesh (New)',
  '38': 'Ladakh',
};

const GSTIN_CHARSET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const GSTIN_REGEX =
  /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export type GstinValidationFailure =
  | 'EMPTY'
  | 'LENGTH'
  | 'FORMAT'
  | 'STATE_CODE'
  | 'PAN'
  | 'CHECKSUM';

export interface GstinValidationResult {
  valid: boolean;
  gstin: string;
  stateCode?: string;
  stateName?: string;
  pan?: string;
  reason?: GstinValidationFailure;
  message?: string;
}

export function normalizeGstin(raw: string): string {
  return raw.replace(/\s+/g, '').toUpperCase();
}

function gstinChecksumChar(gstinWithoutCheck: string): string {
  let factor = 1;
  let sum = 0;
  const base = GSTIN_CHARSET.length;

  for (let i = 0; i < gstinWithoutCheck.length; i += 1) {
    const codePoint = GSTIN_CHARSET.indexOf(gstinWithoutCheck[i]!);
    if (codePoint < 0) return '';
    let product = codePoint * factor;
    factor = factor === 1 ? 2 : 1;
    product = Math.floor(product / base) + (product % base);
    sum += product;
  }

  const checkCodePoint = (base - (sum % base)) % base;
  return GSTIN_CHARSET[checkCodePoint] ?? '';
}

export function validateGstinFormat(raw: string): GstinValidationResult {
  const gstin = normalizeGstin(raw);

  if (!gstin) {
    return {
      valid: false,
      gstin,
      reason: 'EMPTY',
      message: 'GSTIN is required',
    };
  }

  if (gstin.length !== 15) {
    return {
      valid: false,
      gstin,
      reason: 'LENGTH',
      message: 'GSTIN must be exactly 15 characters',
    };
  }

  if (!GSTIN_REGEX.test(gstin)) {
    return {
      valid: false,
      gstin,
      reason: 'FORMAT',
      message: 'GSTIN format is invalid',
    };
  }

  const stateCode = gstin.slice(0, 2);
  if (!VALID_STATE_CODES.has(stateCode)) {
    return {
      valid: false,
      gstin,
      reason: 'STATE_CODE',
      message: 'GSTIN state code is invalid',
    };
  }

  const pan = gstin.slice(2, 12);
  if (!PAN_REGEX.test(pan)) {
    return {
      valid: false,
      gstin,
      reason: 'PAN',
      message: 'GSTIN PAN segment is invalid',
    };
  }

  const expectedCheck = gstinChecksumChar(gstin.slice(0, 14));
  if (!expectedCheck || gstin[14] !== expectedCheck) {
    return {
      valid: false,
      gstin,
      reason: 'CHECKSUM',
      message: 'GSTIN checksum is invalid',
    };
  }

  return {
    valid: true,
    gstin,
    stateCode,
    stateName: STATE_NAMES[stateCode],
    pan,
  };
}

export function stateNameFromCode(stateCode: string | null | undefined): string | null {
  if (!stateCode) return null;
  return STATE_NAMES[stateCode] ?? null;
}
