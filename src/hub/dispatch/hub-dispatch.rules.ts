import type {
  PaymentMethod,
  PaymentStatus,
} from '../../../generated/prisma/client';

const BLOCKED_PAYMENT_STATUSES: PaymentStatus[] = [
  'FAILED',
  'REFUNDED',
  'CANCELLED',
];

const SETTLED_ONLINE_PAYMENT_STATUSES: PaymentStatus[] = [
  'PAID',
  'AUTHORIZED',
  'COLLECTED',
];

export function paymentBlocksDispatch(
  paymentMethod: PaymentMethod | null | undefined,
  paymentStatus: PaymentStatus | null | undefined,
): string | null {
  const status = String(paymentStatus ?? '').toUpperCase();
  const method = String(paymentMethod ?? '').toUpperCase();

  if (BLOCKED_PAYMENT_STATUSES.includes(status as PaymentStatus)) {
    if (status === 'REFUNDED') {
      return 'Refunded orders cannot be dispatched';
    }
    return `Order payment status ${status} cannot be dispatched`;
  }

  if (
    method === 'RAZORPAY' &&
    !SETTLED_ONLINE_PAYMENT_STATUSES.includes(status as PaymentStatus)
  ) {
    return 'Online payment must be completed before dispatch';
  }

  return null;
}

export function isDriverLicenseExpired(
  licenseExpiry: Date | string | null | undefined,
  now = new Date(),
): boolean {
  if (!licenseExpiry) return false;
  const expiry =
    licenseExpiry instanceof Date ? licenseExpiry : new Date(licenseExpiry);
  if (Number.isNaN(expiry.getTime())) return false;
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  );
  return expiry.getTime() < startOfToday.getTime();
}

export function estimateDispatchWeightTons(input: {
  items?: Array<{ quantity: number; unit: string }>;
  deliveryTotalWeightKg?: number | string | { toString(): string } | null;
}): number | null {
  const items = input.items ?? [];
  let tons = 0;
  let hasWeight = false;
  for (const item of items) {
    const unit = (item.unit || '').toLowerCase().trim();
    const qty = Number(item.quantity) || 0;
    if (
      unit === 'kg' ||
      unit === 'kgs' ||
      unit === 'kilogram' ||
      unit === 'kilograms'
    ) {
      tons += qty / 1000;
      hasWeight = true;
    } else if (
      unit === 't' ||
      unit === 'ton' ||
      unit === 'tons' ||
      unit === 'tonne' ||
      unit === 'tonnes' ||
      unit === 'mt'
    ) {
      tons += qty;
      hasWeight = true;
    }
  }
  if (hasWeight) return tons;

  const kg = Number(
    input.deliveryTotalWeightKg == null
      ? 0
      : String(input.deliveryTotalWeightKg),
  );
  if (Number.isFinite(kg) && kg > 0) return kg / 1000;
  return null;
}
