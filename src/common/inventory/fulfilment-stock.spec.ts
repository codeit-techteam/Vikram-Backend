import { getFulfilmentAvailableQty } from './fulfilment-stock';

describe('getFulfilmentAvailableQty', () => {
  it('returns hub available quantity and ignores missing rows', async () => {
    const prisma = {
      hubInventory: {
        aggregate: jest.fn().mockResolvedValue({ _sum: { availableQty: 48 } }),
      },
    };
    await expect(
      getFulfilmentAvailableQty(prisma as never, 'prod-1'),
    ).resolves.toBe(48);
    expect(prisma.hubInventory.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ productId: 'prod-1' }),
      }),
    );
  });

  it('never returns a negative quantity', async () => {
    const prisma = {
      hubInventory: {
        aggregate: jest.fn().mockResolvedValue({ _sum: { availableQty: -3 } }),
      },
    };
    await expect(
      getFulfilmentAvailableQty(prisma as never, 'prod-1'),
    ).resolves.toBe(0);
  });
});
