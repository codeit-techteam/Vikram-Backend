jest.mock('../../../generated/prisma/client', () => ({
  HubOperationStatus: {},
  PrismaClient: class PrismaClient {},
  Prisma: {
    PrismaClientKnownRequestError: class PrismaClientKnownRequestError extends Error {
      code: string;
      constructor(message: string, { code }: { code: string }) {
        super(message);
        this.code = code;
      }
    },
  },
}));

jest.mock('../../common/database/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

jest.mock('../orders/hub-orders.service', () => ({
  HubOrdersService: class HubOrdersService {},
}));

jest.mock('../repositories/hub-order.repository', () => ({
  HubOrderRepository: class HubOrderRepository {},
}));

jest.mock('../../modules/orders/order-events.service', () => ({
  OrderEventsService: class OrderEventsService {},
}));

jest.mock('../../modules/vehicles/vehicle-compliance.util', () => ({
  evaluateVehicleCompliance: () => ({
    isCompliant: true,
    blockReasons: [],
    flags: {},
  }),
  RUNNING_VEHICLE_STATUSES: ['OUT_FOR_DELIVERY'],
}));

jest.mock('../constants/hub.constants', () => ({
  PENDING_DISPATCH_STATUSES: [
    'ACCEPTED_BY_HUB',
    'PROCESSING',
    'PICKING',
    'PACKED',
    'READY_FOR_DISPATCH',
    'DRIVER_ASSIGNED',
  ],
}));

jest.mock('../../modules/orders/order-lifecycle.constants', () => ({
  getOrderStatusLabel: (status: string) => status,
}));

jest.mock('../common/hub-date.util', () => ({
  generateDispatchNo: () => 'DSP-TEST',
}));

import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { HubDispatchService } from './hub-dispatch.service';

type Tx = Record<string, any>;

function createService(txFactory: () => Tx) {
  const prisma = {
    $transaction: jest.fn(async (fn: (tx: Tx) => Promise<unknown>) =>
      fn(txFactory()),
    ),
    hubDispatch: {
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  const service = new HubDispatchService(
    prisma as never,
    {} as never,
    { emitOrderUpdated: jest.fn() } as never,
    {} as never,
  );
  jest
    .spyOn(service, 'getById')
    .mockResolvedValue({ id: 'dispatch-1' } as never);
  return { service, prisma };
}

const HUB = '7970d6a1-4519-462e-ae94-37d4f5456605';
const ORDER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001';
const DRIVER = '00000000-0000-4000-8000-000000000011';
const VEHICLE = '7a33175f-b7b9-4ccb-b9e8-bbbb9732dd73';

function baseOrder(overrides: Record<string, unknown> = {}) {
  return {
    id: ORDER,
    orderNumber: 'BJW-TEST-1',
    hubId: HUB,
    orderStatus: 'ACCEPTED_BY_HUB',
    paymentMethod: 'RAZORPAY',
    paymentStatus: 'PAID',
    addressId: 'addr',
    deliveryAddress: { line1: 'Kalyani' },
    customerId: 'cust',
    customer: { id: 'cust', fullName: 'Play Reviewer', phone: '999' },
    items: [{ quantity: 1, unit: 'Nos' }],
    dispatch: null,
    deliveryTotalWeightKg: 2.5,
    ...overrides,
  };
}

describe('HubDispatchService.planAndDispatch', () => {
  const dto = {
    orderId: ORDER,
    driverId: DRIVER,
    vehicleId: VEHICLE,
    deliverySlot: '01:00 PM',
  };

  it('rejects an unknown order with 404', async () => {
    const { service } = createService(() => ({
      order: { findFirst: jest.fn().mockResolvedValue(null) },
      $executeRaw: jest.fn(),
    }));
    await expect(
      service.planAndDispatch(HUB, dto, 'Rahul Sharma'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects cancelled orders', async () => {
    const order = baseOrder({ orderStatus: 'CANCELLED' });
    const { service } = createService(() => ({
      order: { findFirst: jest.fn().mockResolvedValue(order) },
      $executeRaw: jest.fn(),
    }));
    await expect(
      service.planAndDispatch(HUB, dto, 'Rahul Sharma'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects refunded orders', async () => {
    const order = baseOrder({ paymentStatus: 'REFUNDED' });
    const { service } = createService(() => ({
      order: { findFirst: jest.fn().mockResolvedValue(order) },
      $executeRaw: jest.fn(),
    }));
    await expect(
      service.planAndDispatch(HUB, dto, 'Rahul Sharma'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects an unavailable vehicle', async () => {
    const order = baseOrder();
    const { service } = createService(() => ({
      order: { findFirst: jest.fn().mockResolvedValue(order) },
      driver: {
        findFirst: jest.fn().mockResolvedValue({
          id: DRIVER,
          availability: 'AVAILABLE',
          onLeave: false,
          licenseExpiry: null,
          vehicleId: VEHICLE,
          name: 'Amit Das',
          phone: '1',
        }),
      },
      vehicle: {
        findFirst: jest.fn().mockResolvedValue({
          id: VEHICLE,
          status: 'MAINTENANCE',
          registration: 'WB12AB1234',
          capacity: 10,
        }),
      },
      $executeRaw: jest.fn(),
    }));
    await expect(
      service.planAndDispatch(HUB, dto, 'Rahul Sharma'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects an unavailable driver', async () => {
    const order = baseOrder();
    const { service } = createService(() => ({
      order: { findFirst: jest.fn().mockResolvedValue(order) },
      driver: {
        findFirst: jest.fn().mockResolvedValue({
          id: DRIVER,
          availability: 'ON_DELIVERY',
          onLeave: false,
          licenseExpiry: null,
          name: 'Amit Das',
        }),
      },
      $executeRaw: jest.fn(),
    }));
    await expect(
      service.planAndDispatch(HUB, dto, 'Rahul Sharma'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects insufficient vehicle capacity', async () => {
    const order = baseOrder({
      items: [{ quantity: 20, unit: 'Ton' }],
    });
    const { service } = createService(() => ({
      order: { findFirst: jest.fn().mockResolvedValue(order) },
      driver: {
        findFirst: jest.fn().mockResolvedValue({
          id: DRIVER,
          availability: 'AVAILABLE',
          onLeave: false,
          licenseExpiry: null,
          vehicleId: VEHICLE,
          name: 'Amit Das',
        }),
      },
      vehicle: {
        findFirst: jest.fn().mockResolvedValue({
          id: VEHICLE,
          status: 'AVAILABLE',
          registration: 'WB12AB1234',
          capacity: 10,
          payloadKg: null,
          insuranceExpiry: null,
          fitnessExpiry: null,
          pucExpiry: null,
          permitExpiry: null,
          permitNumber: null,
          roadTaxExpiry: null,
        }),
      },
      $executeRaw: jest.fn(),
    }));
    await expect(
      service.planAndDispatch(HUB, dto, 'Rahul Sharma'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('returns the existing dispatch on an identical retry', async () => {
    const existing = {
      id: 'dispatch-1',
      status: 'IN_PROGRESS',
      driverId: DRIVER,
      vehicleId: VEHICLE,
      dispatchNo: 'DSP-1',
    };
    const order = baseOrder({
      orderStatus: 'OUT_FOR_DELIVERY',
      dispatch: existing,
    });
    const { service } = createService(() => ({
      order: { findFirst: jest.fn().mockResolvedValue(order) },
      driver: {
        findFirst: jest.fn().mockResolvedValue({
          id: DRIVER,
          name: 'Amit Das',
          phone: '1',
        }),
      },
      vehicle: {
        findFirst: jest.fn().mockResolvedValue({
          id: VEHICLE,
          registration: 'WB12AB1234',
        }),
      },
      $executeRaw: jest.fn(),
    }));
    await expect(
      service.planAndDispatch(HUB, dto, 'Rahul Sharma'),
    ).resolves.toEqual({ id: 'dispatch-1' });
  });
});
