/* PrismaService and transaction clients are structurally compatible. */
type InventoryReader = {
  hubInventory: {
    aggregate: (args: any) => Promise<any>;
    findUnique: (args: any) => Promise<any>;
  };
  product: {
    update: (args: any) => Promise<any>;
  };
  productVariant: {
    updateMany: (args: any) => Promise<any>;
  };
};

const ACTIVE_HUB = {
  deletedAt: null,
  isActive: true,
  status: 'ACTIVE',
} as const;

/**
 * Fulfilment availability is hub inventory availableQty.
 * Variant.stock and product.stockLeft are not independent stock sources.
 */
export async function getFulfilmentAvailableQty(
  prisma: InventoryReader,
  productId: string,
  hubId?: string,
): Promise<number> {
  const aggregates = await prisma.hubInventory.aggregate({
    where: {
      productId,
      ...(hubId ? { hubId } : {}),
      hub: ACTIVE_HUB,
    },
    _sum: { availableQty: true },
  });
  return Math.max(0, aggregates._sum.availableQty ?? 0);
}

export async function getWarehouseStockSnapshot(
  prisma: InventoryReader,
  warehouseId: string,
  productId: string,
): Promise<{
  availableQty: number;
  reservedQty: number;
  currentQty: number;
}> {
  const row = await prisma.hubInventory.findUnique({
    where: { hubId_productId: { hubId: warehouseId, productId } },
    select: { availableQty: true, reservedQty: true },
  });
  const availableQty = row?.availableQty ?? 0;
  const reservedQty = row?.reservedQty ?? 0;
  return {
    availableQty,
    reservedQty,
    currentQty: availableQty + reservedQty,
  };
}

/** Keep CMS cache fields aligned with fulfilment inventory. Never invent stock. */
export async function syncCatalogStockCache(
  prisma: InventoryReader,
  productId: string,
): Promise<number> {
  const available = await getFulfilmentAvailableQty(prisma, productId);
  await prisma.product.update({
    where: { id: productId },
    data: {
      stockLeft: available,
      status: available > 0 ? 'IN STOCK' : 'OUT OF STOCK',
    },
  });
  await prisma.productVariant.updateMany({
    where: { productId, deletedAt: null, isActive: true },
    data: {
      stock: available,
      inStock: available > 0,
    },
  });
  return available;
}
