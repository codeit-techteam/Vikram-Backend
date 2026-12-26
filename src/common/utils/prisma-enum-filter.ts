import { BadRequestException } from '@nestjs/common';
import {
  resolveOrderStatusWhere,
  type OrderStatusWhere,
} from '../../modules/orders/order-lifecycle.constants';

const IGNORED_FILTERS = new Set(['', 'ALL']);

function normalizeFilter(value: string): string {
  return value.trim().toUpperCase().replace(/-/g, '_');
}

function enumValues<T extends string>(
  allowed: readonly T[] | Record<string, T>,
): T[] {
  return Array.isArray(allowed) ? [...allowed] : Object.values(allowed);
}

/**
 * Parse an optional list-filter enum.
 * Empty / ALL values are ignored. Unknown values throw 400 instead of
 * reaching Prisma, which currently crashes the process on invalid enums.
 */
export function parseOptionalEnumFilter<T extends string>(
  value: string | undefined | null,
  allowed: readonly T[] | Record<string, T>,
  aliases: Record<string, T> = {},
  field = 'status',
): T | undefined {
  if (value == null) return undefined;
  const raw = String(value).trim();
  if (!raw) return undefined;

  const normalized = normalizeFilter(raw);
  if (IGNORED_FILTERS.has(normalized)) return undefined;

  const alias = aliases[raw] ?? aliases[normalized] ?? aliases[raw.toLowerCase()];
  if (alias) return alias;

  const match = enumValues(allowed).find(
    (item) => item === raw || item === normalized,
  );
  if (match) return match;

  throw new BadRequestException(`Invalid ${field} filter: ${raw}`);
}

export function requireOrderStatusWhere(
  value?: string | null,
): OrderStatusWhere | undefined {
  const resolved = resolveOrderStatusWhere(value);
  if (resolved === 'INVALID') {
    throw new BadRequestException(`Invalid status filter: ${String(value)}`);
  }
  return resolved;
}
