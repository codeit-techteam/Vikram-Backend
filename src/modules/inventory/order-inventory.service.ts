import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../common/database/prisma.service';
import { syncCatalogStockCache } from '../../common/inventory/fulfilment-stock';

type Tx = Prisma.TransactionClient;

export type StockLine = {
  productId: string;
  quantity: number;
  name?: string | null;
};

@Injectable()
export class OrderInventoryService {
  constructor(private readonly prisma: PrismaService) {}

  async reserveForOrder(
    tx: Tx,
    input: {
      orderId: string;
      hubId: string;
      items: StockLine[];
      actor?: string;
    },
  ): Promise<void> {
    for (const item of input.items) {
      await this.lockRow(tx, input.hubId, item.productId);
      const reserved = await tx.hubInventory.updateMany({
        where: {
          hubId: input.hubId,
          productId: item.productId,
          availableQty: { gte: item.quantity },
        },
        data: {
          availableQty: { decrement: item.quantity },
          reservedQty: { increment: item.quantity },
        },
      });
      if (reserved.count === 0) {
        throw new BadRequestException(
          `Insufficient stock at hub for "${item.name ?? item.productId}"`,
        );
      }
      await this.writeLedger(tx, {
        hubId: input.hubId,
        productId: item.productId,
        type: 'ORDER_RESERVE',
        quantity: item.quantity,
        orderId: input.orderId,
        actor: input.actor ?? 'SYSTEM',
        idempotencyKey: `order-reserve:${input.orderId}:${item.productId}`,
      });
      await syncCatalogStockCache(tx, item.productId);
    }

    await tx.order.update({
      where: { id: input.orderId },
      data: { stockReservedAt: new Date(), stockReleasedAt: null },
    });
  }

  async releaseForOrder(
    tx: Tx,
    input: {
      orderId: string;
      hubId: string | null | undefined;
      items: StockLine[];
      actor?: string;
    },
  ): Promise<void> {
    if (!input.hubId) return;

    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      select: { stockReleasedAt: true, stockConsumedAt: true },
    });
    if (!order || order.stockReleasedAt || order.stockConsumedAt) return;

    for (const item of input.items) {
      const key = `order-release:${input.orderId}:${item.productId}`;
      const existing = await tx.inventoryLedgerEntry.findUnique({
        where: { idempotencyKey: key },
      });
      if (existing) continue;

      await this.lockRow(tx, input.hubId, item.productId);
      const released = await tx.hubInventory.updateMany({
        where: {
          hubId: input.hubId,
          productId: item.productId,
          reservedQty: { gte: item.quantity },
        },
        data: {
          availableQty: { increment: item.quantity },
          reservedQty: { decrement: item.quantity },
        },
      });
      if (released.count === 0) continue;

      await this.writeLedger(tx, {
        hubId: input.hubId,
        productId: item.productId,
        type: 'ORDER_RELEASE',
        quantity: item.quantity,
        orderId: input.orderId,
        actor: input.actor ?? 'SYSTEM',
        idempotencyKey: key,
      });
      await syncCatalogStockCache(tx, item.productId);
    }

    await tx.order.update({
      where: { id: input.orderId },
      data: { stockReleasedAt: new Date() },
    });
  }

  async consumeForOrder(
    tx: Tx,
    input: {
      orderId: string;
      hubId: string | null | undefined;
      items: StockLine[];
      actor?: string;
    },
  ): Promise<void> {
    if (!input.hubId) return;

    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      select: { stockConsumedAt: true, stockReleasedAt: true },
    });
    if (!order || order.stockConsumedAt || order.stockReleasedAt) return;

    for (const item of input.items) {
      const key = `order-consume:${input.orderId}:${item.productId}`;
      const existing = await tx.inventoryLedgerEntry.findUnique({
        where: { idempotencyKey: key },
      });
      if (existing) continue;

      await this.lockRow(tx, input.hubId, item.productId);
      const consumed = await tx.hubInventory.updateMany({
        where: {
          hubId: input.hubId,
          productId: item.productId,
          reservedQty: { gte: item.quantity },
        },
        data: { reservedQty: { decrement: item.quantity } },
      });
      if (consumed.count === 0) {
        throw new BadRequestException(
          `Reserved stock missing while completing delivery for ${item.productId}`,
        );
      }
      await this.writeLedger(tx, {
        hubId: input.hubId,
        productId: item.productId,
        type: 'ORDER_CONSUME',
        quantity: item.quantity,
        orderId: input.orderId,
        actor: input.actor ?? 'SYSTEM',
        idempotencyKey: key,
      });
      await syncCatalogStockCache(tx, item.productId);
    }

    await tx.order.update({
      where: { id: input.orderId },
      data: { stockConsumedAt: new Date() },
    });
  }

  async restockAccepted(
    tx: Tx,
    input: {
      hubId: string;
      productId: string;
      quantity: number;
      refundRequestId: string;
      actor?: string;
    },
  ): Promise<void> {
    if (input.quantity <= 0) return;
    const key = `refund-restock:${input.refundRequestId}:${input.productId}`;
    const existing = await tx.inventoryLedgerEntry.findUnique({
      where: { idempotencyKey: key },
    });
    if (existing) return;

    await this.ensureRow(tx, input.hubId, input.productId);
    await this.lockRow(tx, input.hubId, input.productId);
    await tx.hubInventory.update({
      where: {
        hubId_productId: { hubId: input.hubId, productId: input.productId },
      },
      data: { availableQty: { increment: input.quantity } },
    });
    await this.writeLedger(tx, {
      hubId: input.hubId,
      productId: input.productId,
      type: 'RETURN_RESTOCK',
      quantity: input.quantity,
      orderId: input.refundRequestId,
      actor: input.actor ?? 'ADMIN',
      idempotencyKey: key,
    });
    await syncCatalogStockCache(tx, input.productId);
  }

  async quarantineDamaged(
    tx: Tx,
    input: {
      hubId: string;
      productId: string;
      quantity: number;
      refundRequestId: string;
      actor?: string;
    },
  ): Promise<void> {
    if (input.quantity <= 0) return;
    const key = `refund-quarantine:${input.refundRequestId}:${input.productId}`;
    const existing = await tx.inventoryLedgerEntry.findUnique({
      where: { idempotencyKey: key },
    });
    if (existing) return;

    await this.ensureRow(tx, input.hubId, input.productId);
    await this.lockRow(tx, input.hubId, input.productId);
    await tx.hubInventory.update({
      where: {
        hubId_productId: { hubId: input.hubId, productId: input.productId },
      },
      data: { damagedQty: { increment: input.quantity } },
    });
    await this.writeLedger(tx, {
      hubId: input.hubId,
      productId: input.productId,
      type: 'RETURN_QUARANTINE',
      quantity: input.quantity,
      orderId: input.refundRequestId,
      actor: input.actor ?? 'ADMIN',
      idempotencyKey: key,
    });
  }

  async loadOrderItems(
    tx: Tx | PrismaService,
    orderId: string,
  ): Promise<StockLine[]> {
    return tx.orderItem.findMany({
      where: { orderId },
      select: { productId: true, quantity: true, name: true },
    });
  }

  private async ensureRow(tx: Tx, hubId: string, productId: string) {
    await tx.hubInventory.upsert({
      where: { hubId_productId: { hubId, productId } },
      create: { hubId, productId, availableQty: 0, reservedQty: 0 },
      update: {},
    });
  }

  private async lockRow(tx: Tx, hubId: string, productId: string) {
    await this.ensureRow(tx, hubId, productId);
    await tx.$queryRaw`
      SELECT id FROM hub_inventory
      WHERE hub_id = ${hubId}::uuid AND product_id = ${productId}::uuid
      FOR UPDATE
    `;
  }

  private async writeLedger(
    tx: Tx,
    input: {
      hubId: string;
      productId: string;
      type:
        | 'ORDER_RESERVE'
        | 'ORDER_RELEASE'
        | 'ORDER_CONSUME'
        | 'RETURN_RESTOCK'
        | 'RETURN_QUARANTINE';
      quantity: number;
      orderId: string;
      actor: string;
      idempotencyKey: string;
    },
  ) {
    const row = await tx.hubInventory.findUnique({
      where: {
        hubId_productId: { hubId: input.hubId, productId: input.productId },
      },
      select: { availableQty: true, reservedQty: true },
    });
    const closing = (row?.availableQty ?? 0) + (row?.reservedQty ?? 0);
    const opening =
      input.type === 'ORDER_RESERVE' || input.type === 'ORDER_CONSUME'
        ? closing
        : input.type === 'ORDER_RELEASE' || input.type === 'RETURN_RESTOCK'
          ? closing - input.quantity
          : closing;

    try {
      await tx.inventoryLedgerEntry.create({
        data: {
          hubId: input.hubId,
          productId: input.productId,
          type: input.type,
          quantity: input.quantity,
          openingQty: Math.max(0, opening),
          closingQty: Math.max(0, closing),
          reason: input.type,
          referenceNo: input.orderId.slice(0, 80),
          createdBy: input.actor.slice(0, 200),
          idempotencyKey: input.idempotencyKey,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        return;
      }
      throw error;
    }
  }
}
