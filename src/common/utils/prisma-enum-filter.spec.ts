import { BadRequestException } from '@nestjs/common';
import {
  parseOptionalEnumFilter,
  requireOrderStatusWhere,
} from './prisma-enum-filter';

describe('prisma enum list filters', () => {
  it('ignores empty and ALL values', () => {
    expect(parseOptionalEnumFilter(undefined, ['PAID', 'PENDING'])).toBeUndefined();
    expect(parseOptionalEnumFilter('ALL', ['PAID', 'PENDING'])).toBeUndefined();
  });

  it('maps aliases and rejects unknown enum values', () => {
    expect(
      parseOptionalEnumFilter('CRITICAL', ['LOW', 'URGENT'], {
        CRITICAL: 'URGENT',
      }),
    ).toBe('URGENT');
    expect(() => parseOptionalEnumFilter('PARTIAL', ['PAID', 'PENDING'])).toThrow(
      BadRequestException,
    );
  });

  it('maps admin UI order buckets without sending invalid Prisma enums', () => {
    expect(requireOrderStatusWhere('ACTIVE')).toEqual({
      in: [
        'PENDING',
        'CONFIRMED',
        'HUB_ASSIGNED',
        'AWAITING_HUB_ALLOCATION',
      ],
    });
    expect(requireOrderStatusWhere('IN_TRANSIT')).toEqual({
      in: ['DRIVER_ASSIGNED', 'OUT_FOR_DELIVERY', 'DISPATCHED'],
    });
    expect(requireOrderStatusWhere('HUB_PROCESSING')).toEqual({
      in: [
        'ACCEPTED_BY_HUB',
        'PROCESSING',
        'PICKING',
        'PACKED',
        'READY_FOR_DISPATCH',
      ],
    });
    expect(requireOrderStatusWhere('DELIVERED')).toBe('DELIVERED');
    expect(requireOrderStatusWhere('PENDING')).toBe('PENDING');
    expect(requireOrderStatusWhere('HUB_ASSIGNED')).toBe('HUB_ASSIGNED');
    expect(requireOrderStatusWhere('ALL')).toBeUndefined();
    expect(() => requireOrderStatusWhere('NOT_A_STATUS')).toThrow(
      BadRequestException,
    );
  });
});
