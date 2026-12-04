import {
  BULK_DELIVERY_REQUIREMENT_LABELS,
  BULK_PREFERRED_CONTACT_LABELS,
  decimalToNumber,
  normalizeUnit,
} from '../bulk.constants';

const IST = 'Asia/Kolkata';
const PARAM_LIMIT = 900;
const NOT_PROVIDED = 'Not provided';

export interface BulkEnquiryNotifySnapshot {
  id: string;
  enquiryNumber: string;
  customerName: string | null;
  customerPhone: string | null;
  customerEmail: string | null;
  companyName: string | null;
  materialCategoriesJson: unknown;
  materialCategoryName: string | null;
  expectedQuantity: unknown;
  expectedUnit: string | null;
  location: string;
  addressLine: string | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
  deliveryRequirement: string | null;
  preferredContact: string | null;
  additionalNotes: string | null;
  createdAt: Date;
}

export function formatIndiaDateTime(value: Date): string {
  const formatted = new Intl.DateTimeFormat('en-IN', {
    timeZone: IST,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(value);
  return `${formatted} IST`;
}

function clip(value: string): string {
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed) return NOT_PROVIDED;
  if (trimmed.length <= PARAM_LIMIT) return trimmed;
  return `${trimmed.slice(0, PARAM_LIMIT - 1)}…`;
}

function materialLines(snapshot: BulkEnquiryNotifySnapshot): string {
  const rows = Array.isArray(snapshot.materialCategoriesJson)
    ? snapshot.materialCategoriesJson
    : [];
  const parts: string[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const item = row as {
      name?: string;
      quantity?: unknown;
      unit?: string;
    };
    const quantity = decimalToNumber(item.quantity);
    const unit = item.unit?.trim();
    const name = item.name?.trim();
    if (!name || !unit || !(quantity > 0)) continue;
    parts.push(`${name}: ${quantity} ${normalizeUnit(unit)}`);
  }
  if (parts.length) return parts.join('; ');

  const quantity = decimalToNumber(snapshot.expectedQuantity);
  const unit = normalizeUnit(snapshot.expectedUnit);
  const name = snapshot.materialCategoryName?.trim() || 'Material';
  if (quantity > 0) return `${name}: ${quantity} ${unit}`;
  return NOT_PROVIDED;
}

export function formatDeliveryAddress(
  snapshot: Pick<
    BulkEnquiryNotifySnapshot,
    'addressLine' | 'location' | 'city' | 'state' | 'pincode'
  >,
): string {
  const parts = [
    snapshot.addressLine,
    snapshot.location,
    snapshot.city,
    snapshot.state,
    snapshot.pincode,
  ]
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part));
  const unique: string[] = [];
  for (const part of parts) {
    if (!unique.some((existing) => existing.toLowerCase() === part.toLowerCase())) {
      unique.push(part);
    }
  }
  return unique.join(', ');
}

/**
 * Template parameter order for bajriwala_bulk_enquiry_alert.
 * Values are real enquiry fields. Never the literal $FirstName.
 */
export function buildBulkTemplateParams(
  snapshot: BulkEnquiryNotifySnapshot,
): string[] {
  const deliveryLabel = snapshot.deliveryRequirement
    ? (BULK_DELIVERY_REQUIREMENT_LABELS[
        snapshot.deliveryRequirement as keyof typeof BULK_DELIVERY_REQUIREMENT_LABELS
      ] ?? snapshot.deliveryRequirement)
    : NOT_PROVIDED;
  const contactLabel = snapshot.preferredContact
    ? (BULK_PREFERRED_CONTACT_LABELS[
        snapshot.preferredContact as keyof typeof BULK_PREFERRED_CONTACT_LABELS
      ] ?? snapshot.preferredContact)
    : NOT_PROVIDED;

  const customerName = snapshot.customerName?.trim() || NOT_PROVIDED;
  const company = snapshot.companyName?.trim();
  const displayName =
    company && company.toLowerCase() !== customerName.toLowerCase()
      ? `${customerName} (${company})`
      : customerName;

  return [
    clip(snapshot.enquiryNumber),
    clip(displayName),
    clip(snapshot.customerPhone?.trim() || NOT_PROVIDED),
    clip(snapshot.customerEmail?.trim() || NOT_PROVIDED),
    clip(materialLines(snapshot)),
    clip(formatDeliveryAddress(snapshot) || NOT_PROVIDED),
    clip(deliveryLabel),
    clip(contactLabel),
    clip(snapshot.additionalNotes?.trim() || 'None'),
    clip(formatIndiaDateTime(snapshot.createdAt)),
  ];
}

export function templateParamsContainPlaceholder(params: string[]): boolean {
  return params.some((param) => param.includes('$FirstName'));
}

/** Clearly identifiable admin test payload. Not a customer enquiry. */
export function buildAdminTestTemplateParams(sentAt: Date): string[] {
  return [
    'TEST-NOTIFICATION',
    'Bajriwala Admin Test',
    'Not a customer',
    'test@bajriwala.invalid',
    'Test material: 1 Bag',
    'Admin test location',
    'Flexible',
    'WhatsApp',
    'Admin test message. No customer enquiry was created.',
    formatIndiaDateTime(sentAt),
  ];
}
