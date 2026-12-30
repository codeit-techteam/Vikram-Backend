/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-assignment */
jest.mock('../../../generated/prisma/client', () => ({
  EntityStatus: { ACTIVE: 'ACTIVE', INACTIVE: 'INACTIVE' },
  HubRole: { HUB_MANAGER: 'HUB_MANAGER' },
  OrderStatus: {},
  VehicleType: {
    TRUCK: 'TRUCK',
    TEMPO: 'TEMPO',
    BIKE: 'BIKE',
    OTHER: 'OTHER',
  },
  HubProvisionStatus: {
    PENDING: 'PENDING',
    PROCESSING: 'PROCESSING',
    COMPLETED: 'COMPLETED',
    FAILED: 'FAILED',
  },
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

jest.mock('../../hub/dashboard/hub-dashboard.service', () => ({
  HubDashboardService: class HubDashboardService {},
}));

jest.mock('../../hub/repositories/hub-inventory.repository', () => ({
  HubInventoryRepository: class HubInventoryRepository {},
}));

jest.mock('../audit/audit.service', () => ({
  AuditService: class AuditService {},
}));

import { BadRequestException, ConflictException } from '@nestjs/common';
import { AdminHubsService } from './admin-hubs.service';
import { HubProvisionStatus } from '../../../generated/prisma/client';

jest.mock('bcrypt', () => ({
  hash: jest.fn(async () => 'hashed-password'),
}));

type MockPrisma = {
  hub: {
    findFirst: jest.Mock;
    create?: jest.Mock;
  };
  hubUser: {
    findFirst: jest.Mock;
  };
  product: {
    findMany: jest.Mock;
    findFirst: jest.Mock;
  };
  vehicle: {
    findMany: jest.Mock;
  };
  driver: {
    findFirst: jest.Mock;
  };
  hubProvisionOperation: {
    findUnique: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
  };
  $transaction: jest.Mock;
};

function createService(prisma: MockPrisma) {
  const auditService = { log: jest.fn(async () => undefined) };
  return new AdminHubsService(
    prisma as never,
    auditService as never,
    {} as never,
    {} as never,
  );
}

const baseDto = {
  name: 'Gurgaon sec-54',
  code: 'HUB-GGN-001',
  address: 'Sector 54, Golf Course Road, Gurgaon',
  city: 'Gurgaon',
  state: 'Haryana',
  pincode: '122002',
  latitude: 28.4595,
  longitude: 77.0266,
  warehouseId: 'wh-main-gurugram',
  warehouseCode: 'Main Warehouse Gurugram',
  manager: {
    fullName: 'Asha Verma',
    employeeId: 'asha.verma',
    email: 'asha.verma@company.com',
    phone: '9876500001',
    password: 'Asha@123',
  },
  inventory: [
    {
      productId: '2852f3d0-4d39-4dab-9abe-5e96767550a4',
      availableQty: 10,
    },
  ],
  coverage: { serviceRadiusKm: 15, pincodes: ['122002'] },
  vehicles: [{ registration: 'HR26AB1234', vehicleType: 'BIKE', capacity: 10 }],
  drivers: [
    {
      name: 'New Driver',
      phone: '9876500002',
      vehicleType: 'BIKE',
      vehicleNumber: 'HR26AB1234',
    },
  ],
};

function createPrisma(overrides: Partial<MockPrisma> = {}): MockPrisma {
  const prisma: MockPrisma = {
    hub: {
      findFirst: jest.fn(async () => null),
    },
    hubUser: {
      findFirst: jest.fn(async () => null),
    },
    product: {
      findMany: jest.fn(async () => [
        { id: '2852f3d0-4d39-4dab-9abe-5e96767550a4' },
      ]),
      findFirst: jest.fn(async () => null),
    },
    vehicle: {
      findMany: jest.fn(async () => []),
    },
    driver: {
      findFirst: jest.fn(async () => null),
    },
    hubProvisionOperation: {
      findUnique: jest.fn(async () => null),
      create: jest.fn(async ({ data }) => ({
        id: 'op-1',
        ...data,
        updatedAt: new Date(),
      })),
      update: jest.fn(async ({ data }) => ({ id: 'op-1', ...data })),
    },
    $transaction: jest.fn(),
  };
  return Object.assign(prisma, overrides);
}

describe('AdminHubsService.provision', () => {
  it('creates a hub transactionally with inventory, fleet, and manager', async () => {
    const prisma = createPrisma();
    prisma.$transaction.mockImplementation(
      async (fn: (tx: unknown) => unknown) =>
        fn({
          hub: {
            create: jest.fn(async ({ data }) => ({
              id: 'hub-1',
              ...data,
              coveragePolygon: null,
              createdAt: new Date(),
              updatedAt: new Date(),
              deletedAt: null,
            })),
          },
          hubUser: {
            create: jest.fn(async ({ data }) => ({
              id: 'mgr-1',
              ...data,
            })),
          },
          hubInventory: { createMany: jest.fn(async () => ({ count: 1 })) },
          vehicle: {
            create: jest.fn(async ({ data }) => ({
              id: 'veh-1',
              ...data,
            })),
          },
          driver: { create: jest.fn(async () => ({ id: 'drv-1' })) },
        }),
    );

    const service = createService(prisma);
    const result = await service.provision(baseDto, 'admin-1', 'admin@test');

    expect(result.hub.code).toBe('HUB-GGN-001');
    expect(result.inventoryCount).toBe(1);
    expect(result.vehicleCount).toBe(1);
    expect(result.driverCount).toBe(1);
    expect(result.credentials.username).toBe('asha.verma');
    expect(prisma.$transaction).toHaveBeenCalled();
    expect(prisma.hubProvisionOperation.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: HubProvisionStatus.COMPLETED,
        }),
      }),
    );
  });

  it('rejects an invalid service radius before writing', async () => {
    const prisma = createPrisma();
    const service = createService(prisma);
    await expect(
      service.provision(
        { ...baseDto, coverage: { serviceRadiusKm: 0 } },
        'admin-1',
        'admin@test',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects inventory products that are not in the catalog', async () => {
    const prisma = createPrisma();
    prisma.product.findMany.mockResolvedValue([]);
    const service = createService(prisma);
    await expect(
      service.provision(baseDto, 'admin-1', 'admin@test'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects duplicate SKU mappings by resolving unique products', async () => {
    const prisma = createPrisma();
    prisma.$transaction.mockImplementation(
      async (fn: (tx: unknown) => unknown) =>
        fn({
          hub: {
            create: jest.fn(async ({ data }) => ({
              id: 'hub-1',
              ...data,
              coveragePolygon: null,
              createdAt: new Date(),
              updatedAt: new Date(),
              deletedAt: null,
            })),
          },
          hubUser: {
            create: jest.fn(async ({ data }) => ({ id: 'mgr-1', ...data })),
          },
          hubInventory: {
            createMany: jest.fn(async ({ data }) => {
              expect(data).toHaveLength(1);
              return { count: 1 };
            }),
          },
          vehicle: {
            create: jest.fn(async ({ data }) => ({ id: 'veh-1', ...data })),
          },
          driver: { create: jest.fn(async () => ({ id: 'drv-1' })) },
        }),
    );
    const service = createService(prisma);
    const result = await service.provision(
      {
        ...baseDto,
        inventory: [
          {
            productId: '2852f3d0-4d39-4dab-9abe-5e96767550a4',
            availableQty: 10,
          },
          {
            productId: '2852f3d0-4d39-4dab-9abe-5e96767550a4',
            availableQty: 20,
          },
        ],
      },
      'admin-1',
      'admin@test',
    );
    expect(result.inventoryCount).toBe(1);
  });

  it('rejects a vehicle registration that already exists', async () => {
    const prisma = createPrisma();
    prisma.vehicle.findMany.mockResolvedValue([
      { registration: 'WB12AB1234', hubId: 'kal-1' },
    ]);
    const service = createService(prisma);
    await expect(
      service.provision(
        {
          ...baseDto,
          vehicles: [
            { registration: 'WB12AB1234', vehicleType: 'BIKE', capacity: 10 },
          ],
        },
        'admin-1',
        'admin@test',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects creating a manager whose email already exists', async () => {
    const prisma = createPrisma();
    prisma.hubUser.findFirst.mockResolvedValue({
      employeeId: 'rahul.sharma',
      email: 'asha.verma@company.com',
      fullName: 'Rahul Sharma',
    });
    const service = createService(prisma);
    await expect(
      service.provision(baseDto, 'admin-1', 'admin@test'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('returns the original result for a duplicate idempotency key', async () => {
    const prisma = createPrisma();
    prisma.hubProvisionOperation.findUnique.mockResolvedValue({
      id: 'op-existing',
      idempotencyKey: 'same-key',
      status: HubProvisionStatus.COMPLETED,
      resultJson: {
        hub: { id: 'hub-1', code: 'HUB-GGN-001', name: 'Gurgaon sec-54' },
        manager: {
          id: 'mgr-1',
          fullName: 'Asha Verma',
          employeeId: 'asha.verma',
          email: 'asha.verma@company.com',
          phone: '9876500001',
          role: 'HUB_MANAGER',
        },
        credentials: { username: 'asha.verma' },
        inventoryCount: 1,
        driverCount: 1,
        vehicleCount: 1,
      },
      updatedAt: new Date(),
    });
    const service = createService(prisma);
    const result = await service.provision(
      { ...baseDto, idempotencyKey: 'same-key' },
      'admin-1',
      'admin@test',
    );
    expect(result.replayed).toBe(true);
    expect(result.hub.id).toBe('hub-1');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('marks the operation failed when the transaction throws', async () => {
    const prisma = createPrisma();
    prisma.$transaction.mockRejectedValue(new Error('db down'));
    const service = createService(prisma);
    await expect(
      service.provision(baseDto, 'admin-1', 'admin@test'),
    ).rejects.toThrow('db down');
    expect(prisma.hubProvisionOperation.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: HubProvisionStatus.FAILED,
        }),
      }),
    );
  });
});
