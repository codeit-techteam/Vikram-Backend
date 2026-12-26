import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  InvoiceStatus,
  NotificationType,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  DeliveryVehicleType,
} from '../../../generated/prisma/client';
import {
  getCustomerOrderStatusLabel,
  sanitizeCustomerTimelineMessage,
} from '../../common/delivery/customer-delivery.util';
import { PrismaService } from '../../common/database/prisma.service';
import { CacheService } from '../../common/cache/cache.service';
import { CACHE_KEYS, CACHE_TTL } from '../../common/cache/cache.constants';
import { buildPaginationMeta } from '../../common/dto/pagination.dto';
import { formatOrderNumber } from '../../common/shopping/pricing.util';
import { hashQueryParams } from '../../common/utils/prisma.util';
import { isUuid } from '../../common/utils/record-id.util';
import { CheckoutService } from '../checkout/checkout.service';
import { NotificationService } from '../notification/notification.service';
import { LoyaltyTransactionService } from '../loyalty/loyalty-transaction.service';
import { DeliveryBenefitService } from '../delivery/delivery-benefit.service';
import { DeliveryOptionsService } from '../delivery/delivery-options.service';
import { DeliverySlotService } from '../delivery/delivery-slot.service';
import { DeliveryOperatingConfigService } from '../delivery/delivery-operating-config.service';
import {
  DEFAULT_DELIVERY_TIMEZONE,
  DELIVERY_PREFERENCE_LABELS,
  DELIVERY_SLOT_UNAVAILABLE,
} from '../delivery/delivery-preference.constants';
import type { DeliveryPreferenceType } from '../delivery/delivery-preference.constants';
import { mapDeliveryPreferenceView } from '../delivery/delivery-preference.view';
import {
  preferenceRequiresSlot,
  requiresOpenAreaConfirmation,
  sanitizeDeliveryRemark,
  slotMatchesPreference,
  utcToIst,
  validateSlotAgainstOperatingRules,
} from '../delivery/delivery-slot.logic';
import type { DeliveryPreferenceSnapshot } from '../delivery/delivery-preference.view';
import { CancelOrderDto } from './dto/cancel-order.dto';
import { PlaceOrderDto, OrderResponseDto } from './dto/order.dto';
import {
  ACTIVE_ORDER_STATUSES,
  OrderListQueryDto,
  OrderStatusGroup,
} from './dto/order-query.dto';
import {
  OrderDetailResponseDto,
  OrderItemResponseDto,
  OrderListItemDto,
  OrderListResponseDto,
  OrderTimelineEventDto,
} from './dto/order-response.dto';
import { normalizeCatalogUnit } from '../catalog/catalog-display';
import {
  CANCELLABLE_STATUSES,
  ORDER_STATUS_LABELS,
  decimalToNumber,
} from './orders.constants';
import { getOrderStatusLabel } from './order-lifecycle.constants';
import { DeliveryScheduleService } from '../delivery/delivery-schedule.service';
import { GstService } from '../gst/gst.service';
import { OrderEventsService } from './order-events.service';
import { OrderInventoryService } from '../inventory/order-inventory.service';
import { RefundsService } from '../refunds/refunds.service';
import {
  normalizeMediaUrl,
  pickPreferredMediaUrl,
} from '../../common/utils/media-url';

export type PlaceOrderOptions = {
  idempotencyKey?: string | null;
};

export type ConfirmPaidOrderResult =
  'CONFIRMED' | 'ALREADY_CONFIRMED' | 'ORDER_CANCELLED' | 'NOT_FOUND';

const UNPAID_ONLINE_PAYMENT_STATUSES: PaymentStatus[] = [
  PaymentStatus.PENDING,
  PaymentStatus.FAILED,
  PaymentStatus.CANCELLED,
];

const ORDER_ITEM_PRODUCT_SELECT = {
  id: true,
  name: true,
  sku: true,
  brand: true,
  unit: true,
  spec: true,
  productType: true,
  grade: true,
  retailPrice: true,
  category: { select: { name: true } },
  images: {
    where: { deletedAt: null },
    orderBy: [{ isPrimary: 'desc' as const }, { displayOrder: 'asc' as const }],
    take: 6,
    select: { url: true, isPrimary: true, displayOrder: true },
  },
  variants: {
    where: { deletedAt: null },
    orderBy: [{ displayOrder: 'asc' as const }, { createdAt: 'asc' as const }],
    select: { id: true, label: true, displayUnit: true },
  },
} satisfies Prisma.ProductSelect;

const ORDER_ITEMS_WITH_PRODUCT = {
  orderBy: { createdAt: 'asc' as const },
  include: {
    product: { select: ORDER_ITEM_PRODUCT_SELECT },
  },
} satisfies Prisma.Order$itemsArgs;

/** List/recent cards only need OrderItem snapshots — avoid N+1 product media joins. */
const ORDER_ITEMS_SNAPSHOT_ONLY = {
  orderBy: { createdAt: 'asc' as const },
  select: {
    id: true,
    productId: true,
    variantId: true,
    name: true,
    productImage: true,
    sku: true,
    brand: true,
    category: true,
    productType: true,
    grade: true,
    variant: true,
    quantity: true,
    unit: true,
    unitPrice: true,
    mrp: true,
    gst: true,
    subtotal: true,
  },
} satisfies Prisma.Order$itemsArgs;

const ORDER_DETAIL_INCLUDE = {
  customer: {
    select: {
      id: true,
      phone: true,
      email: true,
      fullName: true,
    },
  },
  address: true,
  hub: {
    select: {
      id: true,
      code: true,
      name: true,
      city: true,
      pincode: true,
      phone: true,
    },
  },
  assignedDriver: {
    select: {
      id: true,
      name: true,
      phone: true,
      vehicle: { select: { id: true, registration: true, vehicleType: true } },
    },
  },
  assignedVehicle: {
    select: {
      id: true,
      registration: true,
      vehicleType: true,
    },
  },
  items: ORDER_ITEMS_WITH_PRODUCT,
  timeline: {
    orderBy: { createdAt: 'asc' as const },
  },
  invoice: {
    select: {
      id: true,
      status: true,
      invoiceNumber: true,
    },
  },
  payments: {
    orderBy: { createdAt: 'desc' as const },
    take: 1,
  },
  refunds: {
    orderBy: { createdAt: 'desc' as const },
  },
  refundRequests: {
    orderBy: { createdAt: 'desc' as const },
    take: 5,
  },
} satisfies Prisma.OrderInclude;

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheService,
    private readonly notificationService: NotificationService,
    private readonly checkoutService: CheckoutService,
    private readonly loyaltyTransactionService: LoyaltyTransactionService,
    private readonly deliveryBenefitService: DeliveryBenefitService,
    private readonly deliveryOptionsService: DeliveryOptionsService,
    private readonly deliverySlotService: DeliverySlotService,
    private readonly deliveryOperatingConfig: DeliveryOperatingConfigService,
    private readonly deliveryScheduleService: DeliveryScheduleService,
    private readonly orderEvents: OrderEventsService,
    private readonly gstService: GstService,
    private readonly orderInventory: OrderInventoryService,
    private readonly refundsService: RefundsService,
  ) {}

  async placeOrder(
    customerId: string,
    dto: PlaceOrderDto,
    options?: PlaceOrderOptions,
  ): Promise<OrderResponseDto> {
    const idempotencyKey =
      options?.idempotencyKey?.trim()?.slice(0, 120) || null;

    if (idempotencyKey) {
      const existing = await this.prisma.order.findFirst({
        where: {
          customerId,
          idempotencyKey,
          deletedAt: null,
        },
        include: ORDER_DETAIL_INCLUDE,
      });
      if (existing) {
        return {
          id: existing.id,
          orderNumber: existing.orderNumber,
          orderStatus: existing.orderStatus,
          paymentMethod: existing.paymentMethod,
          paymentStatus: existing.paymentStatus,
          subtotal: decimalToNumber(existing.subtotal),
          gstAmount: decimalToNumber(existing.gstAmount),
          deliveryCharge: decimalToNumber(existing.deliveryCharge),
          grandTotal: decimalToNumber(existing.grandTotal),
          notes: existing.notes,
          deliveryPreferenceType: existing.deliveryPreferenceType,
          scheduledDate: existing.scheduledDate
            ? existing.scheduledDate.toISOString().slice(0, 10)
            : null,
          scheduledSlotId: existing.scheduledSlotId,
          scheduledStartAt: existing.scheduledStartAt?.toISOString() ?? null,
          scheduledEndAt: existing.scheduledEndAt?.toISOString() ?? null,
          deliveryCustomerRemark: existing.deliveryCustomerRemark,
          deliveryCallOnArrival: existing.deliveryCallOnArrival,
          deliveryLeaveAtSecurity: existing.deliveryLeaveAtSecurity,
          deliveryHeavyVehicleAccess: existing.deliveryHeavyVehicleAccess,
          openAreaConfirmed: existing.openAreaConfirmed,
          deliveryPreference: mapDeliveryPreferenceView(existing),
          address: {
            id: existing.address.id,
            line1: existing.address.line1,
            line2: existing.address.line2,
            city: existing.address.city,
            state: existing.address.state,
            pincode: existing.address.pincode,
          },
          items: existing.items.map((item) => this.mapOrderItem(item)),
          timeline: existing.timeline.map((t) => this.mapTimelineEvent(t)),
          gstInvoiceEnabled: existing.gstInvoiceEnabled,
          gstAccountId: existing.gstAccountId,
          gstBillingSnapshot:
            (existing.gstBillingSnapshot as Record<string, unknown> | null) ??
            null,
          createdAt: existing.createdAt.toISOString(),
          updatedAt: existing.updatedAt.toISOString(),
        };
      }
    }

    const paymentMethod = dto.paymentMethod ?? PaymentMethod.CASH;
    const isOnlinePayment = paymentMethod === PaymentMethod.RAZORPAY;

    if (
      paymentMethod !== PaymentMethod.CASH &&
      paymentMethod !== PaymentMethod.MANUAL &&
      paymentMethod !== PaymentMethod.RAZORPAY
    ) {
      throw new BadRequestException(
        'Unsupported payment method. Use CASH, MANUAL, or RAZORPAY.',
      );
    }

    if (!isOnlinePayment) {
      await this.releaseUnpaidOnlineCheckouts(customerId);
    }

    const checkout = await this.checkoutService.prepareCheckout(customerId, {
      addressId: dto.addressId,
      notes: dto.notes,
      loyaltyPointsToRedeem: dto.loyaltyPointsToRedeem,
      deliveryPreferenceType: dto.deliveryPreferenceType,
      scheduledSlotId: dto.scheduledSlotId,
      deliveryCustomerRemark: dto.deliveryCustomerRemark,
    });

    if (
      dto.quoteExpiresAt &&
      Number.isFinite(Date.parse(dto.quoteExpiresAt)) &&
      Date.parse(dto.quoteExpiresAt) < Date.now()
    ) {
      throw new BadRequestException(
        'Checkout quote expired. Refresh checkout and confirm the latest bill.',
      );
    }
    if (
      dto.expectedGrandTotal != null &&
      Number(dto.expectedGrandTotal) !== Number(checkout.grandTotal)
    ) {
      throw new ConflictException({
        code: 'QUOTE_CHANGED',
        message:
          'Checkout totals changed. Review the updated bill before paying.',
        grandTotal: checkout.grandTotal,
        deliveryCharge: checkout.deliveryCharge,
        quoteId: checkout.quoteId,
      });
    }

    if (checkout.serviceable === false) {
      throw new BadRequestException(
        checkout.readinessMessage ||
          "We currently don't deliver to this location.",
      );
    }

    const gstResolution = await this.gstService.resolveOrderGstSnapshot(
      customerId,
      {
        gstInvoiceEnabled: dto.gstInvoiceEnabled === true,
        gstAccountId: dto.gstAccountId ?? null,
      },
    );

    const preferenceType = (dto.deliveryPreferenceType ??
      checkout.deliveryOptions?.defaultPreference ??
      'ASAP') as DeliveryPreferenceType;
    const deliveryOptions = checkout.deliveryOptions;
    const customerRemark = sanitizeDeliveryRemark(
      dto.deliveryCustomerRemark ?? dto.notes,
    );
    const callOnArrival = Boolean(dto.deliveryCallOnArrival);
    const leaveAtSecurity = Boolean(dto.deliveryLeaveAtSecurity);
    const heavyVehicleAccess = Boolean(dto.deliveryHeavyVehicleAccess);
    const openAreaConfirmed =
      dto.openAreaConfirmed === undefined
        ? null
        : Boolean(dto.openAreaConfirmed);

    if (
      requiresOpenAreaConfirmation(checkout.deliveryVehicleType) &&
      openAreaConfirmed !== true
    ) {
      throw new BadRequestException(
        'Please confirm there is an open/accessible area for delivery.',
      );
    }

    const operating = await this.deliveryOperatingConfig.getConfig();

    if (preferenceRequiresSlot(preferenceType)) {
      if (!dto.scheduledSlotId) {
        throw new BadRequestException('Please choose a delivery time.');
      }
      if (!deliveryOptions?.serviceable) {
        throw new BadRequestException(
          "We currently don't deliver to this location.",
        );
      }
      const selectedSlot = this.deliveryOptionsService.findSlot(
        deliveryOptions,
        dto.scheduledSlotId,
      );
      if (!selectedSlot?.available) {
        throw new BadRequestException({
          message:
            'Your selected delivery slot is no longer available. Please choose another slot.',
          code: DELIVERY_SLOT_UNAVAILABLE,
        });
      }
      const slotRuleError = validateSlotAgainstOperatingRules({
        dateKey: selectedSlot.date,
        startMinutes: selectedSlot.startMinutes,
        endMinutes: selectedSlot.endMinutes,
        operating,
      });
      if (slotRuleError) {
        throw new BadRequestException({
          message: `This delivery time is outside our delivery hours. Available delivery time is ${
            deliveryOptions.operatingWindow?.start ?? '11:00 AM'
          } – ${deliveryOptions.operatingWindow?.end ?? '4:30 PM'}.`,
          code: DELIVERY_SLOT_UNAVAILABLE,
        });
      }
      const todayKey = utcToIst().dateKey;
      if (
        !slotMatchesPreference({
          type: preferenceType,
          slotDateKey: selectedSlot.date,
          todayKey,
        })
      ) {
        throw new BadRequestException(
          'Selected slot does not match the delivery preference.',
        );
      }
    } else if (
      preferenceType === 'ASAP' &&
      deliveryOptions &&
      !deliveryOptions.asap.available
    ) {
      throw new BadRequestException(
        deliveryOptions.asap.reason ||
          'Fastest delivery is not available right now. Please choose another time.',
      );
    }

    const selectedSlot =
      preferenceRequiresSlot(preferenceType) &&
      dto.scheduledSlotId &&
      deliveryOptions
        ? this.deliveryOptionsService.findSlot(
            deliveryOptions,
            dto.scheduledSlotId,
          )
        : null;

    const selectedAt = new Date();
    const expectedDeliveryAt = selectedSlot
      ? new Date(selectedSlot.endAt)
      : checkout.deliveryEtaMaxMinutes
        ? new Date(
            selectedAt.getTime() + checkout.deliveryEtaMaxMinutes * 60_000,
          )
        : checkout.deliveryETA
          ? new Date(selectedAt.getTime() + checkout.deliveryETA * 60_000)
          : null;

    const instructionsJson = {
      text: customerRemark,
      callOnArrival,
      leaveAtSecurity,
      heavyVehicleAccess,
      openAreaConfirmed,
    };

    const preferenceSnapshot: DeliveryPreferenceSnapshot = {
      type: preferenceType,
      label: DELIVERY_PREFERENCE_LABELS[preferenceType],
      scheduledDate: selectedSlot?.date ?? null,
      scheduledDateLabel: selectedSlot?.dateLabel ?? null,
      scheduledSlotId: selectedSlot?.slotId ?? null,
      scheduledSlotLabel: selectedSlot?.label ?? null,
      scheduledStartAt: selectedSlot?.startAt ?? null,
      scheduledEndAt: selectedSlot?.endAt ?? null,
      customerRemark,
      selectedAt: selectedAt.toISOString(),
      timezone: operating.timezone || DEFAULT_DELIVERY_TIMEZONE,
      etaMinMinutes: checkout.deliveryEtaMinMinutes ?? null,
      etaMaxMinutes: checkout.deliveryEtaMaxMinutes ?? null,
      etaLabel:
        preferenceType === 'ASAP'
          ? (checkout.deliveryMessage ?? deliveryOptions?.asap.etaLabel ?? null)
          : selectedSlot
            ? `${selectedSlot.dateLabel}, ${selectedSlot.label}`
            : null,
      vehicleType: checkout.deliveryVehicleType ?? null,
      vehicleDisplayName: checkout.deliveryVehicleDisplayName ?? null,
      hubId: deliveryOptions?.hubId ?? null,
      hubName: checkout.fulfillmentHubName ?? deliveryOptions?.hubName ?? null,
    };

    const routing = await this.checkoutService.routeHubForAddress(
      checkout.address,
      checkout.items.map((item) => ({
        productId: item.productId,
        quantity: item.quantity,
      })),
    );

    const order = await this.prisma.$transaction(
      async (tx) => {
        const orderNumber = await this.nextOrderNumber(tx);
        const assignableHub = routing.assignableHub;
        const hubCanFulfill = assignableHub != null;
        const assignedHubId = hubCanFulfill ? assignableHub.id : null;
        const finalStatus = isOnlinePayment
          ? OrderStatus.PENDING
          : hubCanFulfill
            ? OrderStatus.HUB_ASSIGNED
            : OrderStatus.AWAITING_HUB_ALLOCATION;
        const hubAssignmentReason = hubCanFulfill ? 'ASSIGNED' : routing.reason;
        const hubRoutingSnapshot = routing.snapshot as Prisma.InputJsonValue;

        const created = await tx.order.create({
          data: {
            orderNumber,
            customerId,
            addressId: checkout.address.id,
            hubId: assignedHubId,
            hubAssignmentReason,
            hubRoutingSnapshot,
            orderStatus: finalStatus,
            paymentMethod,
            paymentStatus: PaymentStatus.PENDING,
            subtotal: checkout.subtotal,
            gstAmount: checkout.gstAmount,
            deliveryCharge: checkout.deliveryCharge,
            discountAmount: checkout.discount,
            membershipDiscount: checkout.membershipDiscount,
            loyaltyPointsUsed: checkout.loyaltyUsed,
            grandTotal: checkout.grandTotal,
            bikeDeliveryFree: checkout.bikeDeliveryFree,
            companyAbsorbedDelivery: checkout.companyAbsorbedDelivery ?? 0,
            deliveryPricingRuleId: checkout.deliveryPricingRuleId ?? null,
            deliveryVehicleType:
              (checkout.deliveryVehicleType as
                DeliveryVehicleType | null | undefined) ?? null,
            deliveryDistanceKm: checkout.deliveryDistanceKm ?? null,
            deliveryPricingVersion: checkout.deliveryPricingVersion ?? null,
            freeDeliveryApplied: checkout.freeDeliveryApplied ?? false,
            deliveryVehicleCount: checkout.deliveryVehicleCount ?? 1,
            deliveryTotalWeightKg: checkout.deliveryTotalWeightKg ?? null,
            deliveryTotalVolumeCft: checkout.deliveryTotalVolumeCft ?? null,
            deliveryTotalQuantity: checkout.deliveryTotalQuantity ?? null,
            deliveryCapacityUsed: checkout.deliveryCapacityUsed ?? null,
            deliveryCapacityLimit: checkout.deliveryCapacityLimit ?? null,
            deliveryFreeReason: checkout.deliveryFreeReason ?? null,
            deliveryRequiresBulkQuote:
              checkout.deliveryRequiresBulkQuote ?? false,
            deliveryMultiVehicle: checkout.deliveryMultiVehicle ?? false,
            deliverySelectionReason: checkout.deliverySelectionReason ?? null,
            deliveryEtaMinMinutes: checkout.deliveryEtaMinMinutes ?? null,
            deliveryEtaMaxMinutes: checkout.deliveryEtaMaxMinutes ?? null,
            deliveryLogisticsType: checkout.deliveryLogisticsType ?? null,
            deliveryPreparationMinutes:
              checkout.deliveryPreparationMinutes ?? null,
            deliveryLoadingMinutes: checkout.deliveryLoadingMinutes ?? null,
            deliveryTravelMinutes: checkout.deliveryTravelMinutes ?? null,
            deliveryUnloadingMinutes: checkout.deliveryUnloadingMinutes ?? null,
            notes: customerRemark ?? dto.notes ?? null,
            deliveryPreferenceType: preferenceType,
            scheduledDate: selectedSlot?.date
              ? new Date(`${selectedSlot.date}T00:00:00.000Z`)
              : null,
            scheduledSlotId: selectedSlot?.slotId ?? null,
            scheduledStartAt: selectedSlot
              ? new Date(selectedSlot.startAt)
              : null,
            scheduledEndAt: selectedSlot ? new Date(selectedSlot.endAt) : null,
            deliveryCustomerRemark: customerRemark,
            deliveryCallOnArrival: callOnArrival,
            deliveryLeaveAtSecurity: leaveAtSecurity,
            deliveryHeavyVehicleAccess: heavyVehicleAccess,
            openAreaConfirmed,
            deliveryInstructionsJson: instructionsJson,
            idempotencyKey,
            deliveryPreferenceSelectedAt: selectedAt,
            deliveryTimezone: operating.timezone || DEFAULT_DELIVERY_TIMEZONE,
            deliveryPreferenceSnapshot: preferenceSnapshot,
            deliveryTermsAccepted: dto.deliveryTermsAccepted === true,
            deliveryTermsVersion:
              dto.deliveryTermsAccepted === true
                ? (dto.deliveryTermsVersion ?? null)
                : null,
            deliveryTermsAcceptedAt:
              dto.deliveryTermsAccepted === true ? selectedAt : null,
            gstInvoiceEnabled: gstResolution.gstInvoiceEnabled,
            gstAccountId: gstResolution.gstAccountId,
            gstBillingSnapshot: gstResolution.snapshot
              ? (gstResolution.snapshot as unknown as Prisma.InputJsonValue)
              : Prisma.JsonNull,
            expectedDeliveryAt,
            deliveryAddress: {
              id: checkout.address.id,
              label: checkout.address.label,
              siteName: checkout.address.label,
              line1: checkout.address.line1,
              line2: checkout.address.line2,
              landmark:
                (checkout.address as { landmark?: string | null }).landmark ??
                null,
              gateNumber:
                (checkout.address as { gateNumber?: string | null })
                  .gateNumber ?? null,
              floor:
                (checkout.address as { floor?: string | null }).floor ?? null,
              city: checkout.address.city,
              state: checkout.address.state,
              pincode: checkout.address.pincode,
              contactPerson:
                (checkout.address as { contactPerson?: string | null })
                  .contactPerson ?? null,
              phone:
                (checkout.address as { phone?: string | null }).phone ?? null,
              latitude: checkout.address.latitude,
              longitude: checkout.address.longitude,
              deliveryNotes:
                (checkout.address as { deliveryNotes?: string | null })
                  .deliveryNotes ?? null,
            },
            items: {
              create: checkout.items.map((item) => ({
                productId: item.productId,
                variantId: item.variantId ?? null,
                name: item.product.name,
                productImage: normalizeMediaUrl(
                  (item.product as { thumbnailUrl?: string | null })
                    .thumbnailUrl ?? null,
                ),
                sku: item.product.sku ?? null,
                hsnCode:
                  (item.product as { hsnCode?: string | null }).hsnCode ?? null,
                brand: item.product.brand ?? null,
                category: item.product.category ?? null,
                productType:
                  (item.product as { productType?: string | null })
                    .productType ?? null,
                grade:
                  (item.product as { grade?: string | null }).grade ?? null,
                variant: item.product.variant ?? null,
                quantity: item.quantity,
                unit: item.product.unit,
                unitPrice: item.price,
                mrp: item.product.mrp ?? item.price,
                gst: item.gst,
                subtotal: item.subtotal,
              })),
            },
            timeline: {
              create: isOnlinePayment
                ? [
                    {
                      status: OrderStatus.PENDING,
                      remarks: 'Order placed. Awaiting online payment.',
                      message: 'Awaiting Payment',
                      updatedBy: 'SYSTEM',
                      updatedByRole: 'SYSTEM',
                    },
                  ]
                : [
                    {
                      status: OrderStatus.PENDING,
                      remarks: preferenceSnapshot.etaLabel
                        ? `Order Placed · ${preferenceSnapshot.label}: ${preferenceSnapshot.etaLabel}`
                        : 'Order Placed',
                      message: 'Order Placed',
                      updatedBy: 'SYSTEM',
                      updatedByRole: 'SYSTEM',
                    },
                    {
                      status: OrderStatus.CONFIRMED,
                      remarks: 'Confirmed',
                      message: 'Confirmed',
                      updatedBy: 'SYSTEM',
                      updatedByRole: 'SYSTEM',
                    },
                    hubCanFulfill
                      ? {
                          status: OrderStatus.HUB_ASSIGNED,
                          remarks: 'Preparing Order',
                          message: 'Preparing Order',
                          updatedBy: 'SYSTEM',
                          updatedByRole: 'SYSTEM',
                        }
                      : {
                          status: OrderStatus.AWAITING_HUB_ALLOCATION,
                          remarks: 'Preparing Order',
                          message: 'Preparing Order',
                          updatedBy: 'SYSTEM',
                          updatedByRole: 'SYSTEM',
                        },
                  ],
            },
          },
          include: {
            items: ORDER_ITEMS_WITH_PRODUCT,
            timeline: { orderBy: { createdAt: 'asc' } },
            hub: true,
            address: true,
          },
        });

        if (hubCanFulfill && assignedHubId) {
          await this.orderInventory.reserveForOrder(tx, {
            orderId: created.id,
            hubId: assignedHubId,
            items: checkout.items.map((item) => ({
              productId: item.productId,
              quantity: item.quantity,
              name: item.product.name,
            })),
            actor: 'SYSTEM',
          });
        }

        if (selectedSlot) {
          await this.deliverySlotService.confirmReservation({
            customerId,
            slotId: selectedSlot.slotId,
            orderId: created.id,
            db: tx,
          });
        }

        const cart = await tx.cart.findUnique({ where: { customerId } });
        if (cart) {
          await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
        }

        if (checkout.loyaltyUsed > 0) {
          await this.loyaltyTransactionService.commitRedemptionForPlacedOrder({
            customerId,
            orderId: created.id,
            orderNumber: created.orderNumber,
            points: checkout.loyaltyUsed,
            tx,
          });
        }

        if (
          (checkout.freeDeliveryApplied || checkout.bikeDeliveryFree) &&
          (checkout.companyAbsorbedDelivery ?? 0) > 0 &&
          checkout.deliveryVehicleType === 'BIKE'
        ) {
          const consumed =
            await this.deliveryBenefitService.consumeFreeBikeDelivery({
              customerId,
              orderId: created.id,
              tx,
            });

          if (!consumed) {
            throw new BadRequestException(
              'Free bike delivery is no longer available. Please refresh checkout and try again.',
            );
          }
        }

        return created;
      },
      { timeout: 15000 },
    );

    if (checkout.loyaltyUsed > 0) {
      await this.cache.del(CACHE_KEYS.LOYALTY(customerId));
    }

    if (isOnlinePayment) {
      await this.notificationService.createForCustomer({
        customerId,
        type: NotificationType.ORDER,
        label: 'PAYMENT PENDING',
        title: `Complete payment for ${order.orderNumber}`,
        body: `Pay ₹${checkout.grandTotal} to confirm order ${order.orderNumber}.`,
        actionLabel: 'Pay Now',
        actionRoute: `/(tabs)/orders`,
        actionVariant: 'primary',
        priority: 10,
      });
    } else {
      await this.notificationService.createForCustomer({
        customerId,
        type: NotificationType.ORDER,
        label: 'ORDER PLACED',
        title: `Order ${order.orderNumber} placed successfully`,
        body: checkout.serviceable
          ? `Your order ${order.orderNumber} has been confirmed. Estimated delivery: ${checkout.deliveryMessage}. Grand total ₹${checkout.grandTotal}. Payment: ${paymentMethod}.`
          : `Your order ${order.orderNumber} has been placed. Grand total ₹${checkout.grandTotal}.`,
        actionLabel: 'View Order',
        actionRoute: `/(tabs)/orders`,
        actionVariant: 'outline',
        priority: 10,
      });
    }

    if (!isOnlinePayment && routing.assignableHub) {
      await this.prisma.hubNotification.create({
        data: {
          hubId: routing.assignableHub.id,
          type: 'ORDER',
          title: `New Order ${order.orderNumber}`,
          body: `COD order ₹${checkout.grandTotal} assigned. Accept and assign a driver.`,
        },
      });
    }

    await this.cache.invalidateAfterOrder(customerId);

    this.orderEvents.emitOrderUpdated({
      orderId: order.id,
      orderNumber: order.orderNumber,
      status: order.orderStatus,
      statusLabel: getCustomerOrderStatusLabel(order.orderStatus),
      updatedAt: order.updatedAt.toISOString(),
      hubId: order.hubId,
      customerId: order.customerId,
    });

    this.logger.log(
      `HUB_ROUTING | Order: ${order.orderNumber} | Status: ${order.orderStatus} | Hub: ${routing.assignableHub?.name ?? 'none'} | Reason: ${routing.reason}`,
    );

    return this.mapPlaceOrderResponse(order);
  }

  private mapPlaceOrderResponse(
    order: Prisma.OrderGetPayload<{
      include: {
        items: typeof ORDER_ITEMS_WITH_PRODUCT;
        timeline: true;
        hub: true;
        address: true;
      };
    }>,
  ): OrderResponseDto {
    return {
      id: order.id,
      orderNumber: order.orderNumber,
      orderStatus: order.orderStatus,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      subtotal: decimalToNumber(order.subtotal),
      gstAmount: decimalToNumber(order.gstAmount),
      deliveryCharge: decimalToNumber(order.deliveryCharge),
      grandTotal: decimalToNumber(order.grandTotal),
      notes: order.notes,
      deliveryPreferenceType: order.deliveryPreferenceType,
      scheduledDate: order.scheduledDate
        ? order.scheduledDate.toISOString().slice(0, 10)
        : null,
      scheduledSlotId: order.scheduledSlotId,
      scheduledStartAt: order.scheduledStartAt?.toISOString() ?? null,
      scheduledEndAt: order.scheduledEndAt?.toISOString() ?? null,
      deliveryCustomerRemark: order.deliveryCustomerRemark,
      deliveryCallOnArrival: order.deliveryCallOnArrival,
      deliveryLeaveAtSecurity: order.deliveryLeaveAtSecurity,
      deliveryHeavyVehicleAccess: order.deliveryHeavyVehicleAccess,
      openAreaConfirmed: order.openAreaConfirmed,
      deliveryTermsAccepted: order.deliveryTermsAccepted,
      deliveryTermsVersion: order.deliveryTermsVersion,
      deliveryTermsAcceptedAt:
        order.deliveryTermsAcceptedAt?.toISOString() ?? null,
      deliveryPreference: mapDeliveryPreferenceView(order),
      address: {
        id: order.address.id,
        line1: order.address.line1,
        line2: order.address.line2,
        city: order.address.city,
        state: order.address.state,
        pincode: order.address.pincode,
      },
      items: order.items.map((item) => this.mapOrderItem(item)),
      timeline: order.timeline.map((t) => this.mapTimelineEvent(t)),
      gstInvoiceEnabled: order.gstInvoiceEnabled,
      gstAccountId: order.gstAccountId,
      gstBillingSnapshot:
        (order.gstBillingSnapshot as Record<string, unknown> | null) ?? null,
      createdAt: order.createdAt.toISOString(),
      updatedAt: order.updatedAt.toISOString(),
    };
  }

  async confirmPaidOrder(orderId: string): Promise<ConfirmPaidOrderResult> {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, deletedAt: null },
      include: { hub: { select: { id: true, name: true } } },
    });
    if (!order) return 'NOT_FOUND';

    if (order.orderStatus === OrderStatus.CANCELLED) {
      this.logger.warn(
        `PAYMENT captured for cancelled order ${order.orderNumber} — refund required, order not revived`,
      );
      return 'ORDER_CANCELLED';
    }

    if (
      order.paymentStatus === PaymentStatus.PAID &&
      order.orderStatus !== OrderStatus.PENDING
    ) {
      return 'ALREADY_CONFIRMED';
    }

    const now = new Date();
    const nextStatus = order.hubId
      ? OrderStatus.HUB_ASSIGNED
      : OrderStatus.AWAITING_HUB_ALLOCATION;

    const advanced = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.order.updateMany({
        where: {
          id: orderId,
          orderStatus: { not: OrderStatus.CANCELLED },
          paymentStatus: {
            notIn: [PaymentStatus.PAID, PaymentStatus.COLLECTED],
          },
        },
        data: {
          paymentStatus: PaymentStatus.PAID,
          orderStatus: nextStatus,
          paymentCollectedAt: now,
        },
      });

      if (updated.count === 0) {
        if (
          order.paymentStatus === PaymentStatus.PAID &&
          order.orderStatus === OrderStatus.PENDING
        ) {
          await tx.order.update({
            where: { id: orderId },
            data: { orderStatus: nextStatus },
          });
        } else {
          return false;
        }
      }

      const existing = await tx.orderTimeline.findFirst({
        where: { orderId, status: OrderStatus.CONFIRMED },
      });
      if (!existing) {
        await tx.orderTimeline.createMany({
          data: [
            {
              orderId,
              status: OrderStatus.CONFIRMED,
              remarks: 'Online payment confirmed',
              message: 'Payment Confirmed',
              updatedBy: 'SYSTEM',
              updatedByRole: 'SYSTEM',
            },
            {
              orderId,
              status: nextStatus,
              remarks: 'Preparing Order',
              message: 'Preparing Order',
              updatedBy: 'SYSTEM',
              updatedByRole: 'SYSTEM',
            },
          ],
        });
      }

      return true;
    });

    if (!advanced) return 'ALREADY_CONFIRMED';

    await this.notificationService.createForCustomer({
      customerId: order.customerId,
      type: NotificationType.ORDER,
      label: 'ORDER CONFIRMED',
      title: `Payment received for ${order.orderNumber}`,
      body: `Your order ${order.orderNumber} is confirmed. Grand total ₹${decimalToNumber(order.grandTotal)}.`,
      actionLabel: 'View Order',
      actionRoute: `/(tabs)/orders`,
      actionVariant: 'outline',
      priority: 10,
    });

    if (order.hubId) {
      await this.prisma.hubNotification.create({
        data: {
          hubId: order.hubId,
          type: 'ORDER',
          title: `New Order ${order.orderNumber}`,
          body: `Online payment received ₹${decimalToNumber(order.grandTotal)}. Accept and assign a driver.`,
        },
      });
    }

    await this.cache.invalidateAfterOrder(order.customerId);

    this.orderEvents.emitOrderUpdated({
      orderId: order.id,
      orderNumber: order.orderNumber,
      status: nextStatus,
      statusLabel: getCustomerOrderStatusLabel(nextStatus),
      updatedAt: now.toISOString(),
      hubId: order.hubId,
      customerId: order.customerId,
    });

    this.logger.log(
      `Online payment confirmed | Order: ${order.orderNumber} | Status: ${nextStatus}`,
    );
    return 'CONFIRMED';
  }

  /**
   * Cancels an online order that was never paid and returns its hub stock,
   * delivery slot, loyalty redemption and free-delivery benefit.
   * Safe to call repeatedly: only the first call on a still-unpaid PENDING order acts.
   */
  async releaseUnpaidOnlineOrder(
    orderId: string,
    reason: string,
  ): Promise<boolean> {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, deletedAt: null },
    });
    if (!order || order.paymentMethod !== PaymentMethod.RAZORPAY) return false;

    const now = new Date();
    const released = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.order.updateMany({
        where: {
          id: orderId,
          orderStatus: OrderStatus.PENDING,
          paymentStatus: { in: UNPAID_ONLINE_PAYMENT_STATUSES },
        },
        data: {
          orderStatus: OrderStatus.CANCELLED,
          paymentStatus: PaymentStatus.CANCELLED,
          cancelReason: reason,
          cancelledAt: now,
        },
      });
      if (updated.count === 0) return false;

      const items = await this.orderInventory.loadOrderItems(tx, orderId);
      await this.orderInventory.releaseForOrder(tx, {
        orderId,
        hubId: order.hubId,
        items,
        actor: 'SYSTEM',
      });

      await tx.payment.updateMany({
        where: {
          orderId,
          status: { in: ['CREATED', 'PENDING', 'FAILED'] },
        },
        data: { status: 'CANCELLED' },
      });

      await this.deliverySlotService.releaseOrderReservation(orderId, tx);

      await tx.orderTimeline.create({
        data: {
          orderId,
          status: OrderStatus.CANCELLED,
          remarks: reason,
          message: 'Payment not completed',
          updatedBy: 'SYSTEM',
          updatedByRole: 'SYSTEM',
        },
      });

      await tx.invoice.updateMany({
        where: { orderId, deletedAt: null },
        data: { status: InvoiceStatus.CANCELLED },
      });
      return true;
    });

    if (!released) return false;

    await this.loyaltyTransactionService.refundRedemptionForCancelledOrder(
      orderId,
    );
    await this.deliveryBenefitService.restoreFreeBikeDelivery({ orderId });
    await this.cache.invalidateOrders(order.customerId);
    await this.cache.invalidateProfile(order.customerId);

    this.orderEvents.emitOrderUpdated({
      orderId,
      orderNumber: order.orderNumber,
      status: OrderStatus.CANCELLED,
      statusLabel: getCustomerOrderStatusLabel(OrderStatus.CANCELLED),
      updatedAt: now.toISOString(),
      hubId: order.hubId,
      customerId: order.customerId,
    });

    this.logger.log(
      `PAYMENT_RELEASE | Order: ${order.orderNumber} | Reason: ${reason}`,
    );
    return true;
  }

  private async releaseUnpaidOnlineCheckouts(
    customerId: string,
  ): Promise<void> {
    const pending = await this.prisma.order.findMany({
      where: {
        customerId,
        deletedAt: null,
        paymentMethod: PaymentMethod.RAZORPAY,
        paymentStatus: { in: UNPAID_ONLINE_PAYMENT_STATUSES },
        orderStatus: OrderStatus.PENDING,
      },
      select: { id: true },
    });

    for (const row of pending) {
      await this.releaseUnpaidOnlineOrder(
        row.id,
        'Switched to another payment method',
      );
    }
  }

  private async nextOrderNumber(tx: Prisma.TransactionClient): Promise<string> {
    const year = new Date().getFullYear();
    const seq = await tx.orderNumberSequence.upsert({
      where: { year },
      create: { year, lastValue: 1 },
      update: { lastValue: { increment: 1 } },
    });
    return formatOrderNumber(year, seq.lastValue);
  }

  async findAll(
    customerId: string,
    query: OrderListQueryDto,
  ): Promise<OrderListResponseDto> {
    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 20, 100);
    const cacheKey =
      CACHE_KEYS.ORDERS(customerId) +
      `:${hashQueryParams({ ...query, page, limit })}`;

    // Never cache search results or active-status snapshots for long — payment /
    // delivery status must stay fresh. Short TTL still helps tab revisits.
    const cached = await this.cache.get<OrderListResponseDto>(cacheKey);
    if (cached && !query.search) return cached;

    const search = query.search?.trim();
    const where: Prisma.OrderWhereInput = {
      customerId,
      deletedAt: null,
      ...(query.status
        ? { orderStatus: query.status }
        : query.statusGroup === OrderStatusGroup.ACTIVE
          ? { orderStatus: { in: ACTIVE_ORDER_STATUSES } }
          : {}),
      ...(query.fromDate || query.toDate
        ? {
            createdAt: {
              ...(query.fromDate ? { gte: new Date(query.fromDate) } : {}),
              ...(query.toDate
                ? { lte: new Date(`${query.toDate}T23:59:59.999Z`) }
                : {}),
            },
          }
        : {}),
      ...(search
        ? {
            OR: [
              { orderNumber: { contains: search, mode: 'insensitive' } },
              {
                items: {
                  some: {
                    OR: [
                      { name: { contains: search, mode: 'insensitive' } },
                      { brand: { contains: search, mode: 'insensitive' } },
                      { sku: { contains: search, mode: 'insensitive' } },
                    ],
                  },
                },
              },
            ],
          }
        : {}),
    };

    const [total, orders] = await this.prisma.$transaction([
      this.prisma.order.count({ where }),
      this.prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        // Lean select — Order rows are wide; list cards need ~12 scalars + snapshots.
        select: {
          id: true,
          orderNumber: true,
          orderStatus: true,
          grandTotal: true,
          paymentStatus: true,
          paymentMethod: true,
          createdAt: true,
          updatedAt: true,
          deliveredAt: true,
          expectedDeliveryAt: true,
          isEmergency: true,
          priorityOrder: true,
          items: ORDER_ITEMS_SNAPSHOT_ONLY,
        },
      }),
    ]);

    const result: OrderListResponseDto = {
      items: orders.map((order) => this.mapListItem(order)),
      meta: buildPaginationMeta(page, limit, total),
    };

    const ttl = query.search
      ? Math.min(CACHE_TTL.ORDERS, 30)
      : query.statusGroup === OrderStatusGroup.ACTIVE
        ? Math.min(CACHE_TTL.ORDERS, 60)
        : CACHE_TTL.ORDERS;
    await this.cache.set(cacheKey, result, ttl);
    return result;
  }

  async getRecentOrders(
    customerId: string,
    limit = 3,
  ): Promise<OrderListItemDto[]> {
    const orders = await this.prisma.order.findMany({
      where: { customerId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        orderNumber: true,
        orderStatus: true,
        grandTotal: true,
        paymentStatus: true,
        paymentMethod: true,
        createdAt: true,
        updatedAt: true,
        deliveredAt: true,
        expectedDeliveryAt: true,
        isEmergency: true,
        priorityOrder: true,
        items: ORDER_ITEMS_SNAPSHOT_ONLY,
      },
    });

    return orders.map((order) => this.mapListItem(order));
  }

  async reorder(
    customerId: string,
    orderId: string,
  ): Promise<{
    cartItemCount: number;
    message: string;
    products: OrderItemResponseDto[];
    addedCount: number;
    unavailableCount: number;
  }> {
    const order = await this.prisma.order.findFirst({
      where: {
        customerId,
        deletedAt: null,
        ...(isUuid(orderId) ? { id: orderId } : { orderNumber: orderId }),
      },
      include: { items: ORDER_ITEMS_WITH_PRODUCT },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    const products = order.items.map((item) => this.mapOrderItem(item));

    return {
      cartItemCount: products.length,
      message: 'Reorder items ready',
      products,
      addedCount: products.length,
      unavailableCount: 0,
    };
  }

  async findOne(
    customerId: string,
    orderId: string,
  ): Promise<OrderDetailResponseDto> {
    const cacheKey = CACHE_KEYS.ORDER_DETAIL(customerId, orderId);
    const cached = await this.cache.get<OrderDetailResponseDto>(cacheKey);
    if (cached) return cached;

    const order = await this.prisma.order.findFirst({
      where: {
        customerId,
        deletedAt: null,
        ...(isUuid(orderId) ? { id: orderId } : { orderNumber: orderId }),
      },
      include: ORDER_DETAIL_INCLUDE,
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    const result = this.mapDetail(order);
    await this.cache.set(cacheKey, result, CACHE_TTL.ORDERS);
    return result;
  }

  async cancel(
    customerId: string,
    orderId: string,
    dto: CancelOrderDto,
  ): Promise<OrderDetailResponseDto> {
    const order = await this.prisma.order.findFirst({
      where: {
        customerId,
        deletedAt: null,
        ...(isUuid(orderId) ? { id: orderId } : { orderNumber: orderId }),
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    if (!CANCELLABLE_STATUSES.includes(order.orderStatus)) {
      throw new BadRequestException(
        `Order cannot be cancelled in status ${ORDER_STATUS_LABELS[order.orderStatus]}. ` +
          'Only Pending, Confirmed, or Hub Assigned orders can be cancelled.',
      );
    }

    orderId = order.id;
    const now = new Date();
    const cancelReason = dto.reason?.trim() || 'Cancelled by customer';

    await this.prisma.$transaction(async (tx) => {
      const items = await this.orderInventory.loadOrderItems(tx, orderId);
      await this.orderInventory.releaseForOrder(tx, {
        orderId,
        hubId: order.hubId,
        items,
        actor: 'CUSTOMER',
      });

      await tx.order.update({
        where: { id: orderId },
        data: {
          orderStatus: OrderStatus.CANCELLED,
          cancelReason,
          cancelledAt: now,
        },
      });

      await this.deliverySlotService.releaseOrderReservation(orderId, tx);

      await tx.orderTimeline.create({
        data: {
          orderId,
          status: OrderStatus.CANCELLED,
          remarks: cancelReason,
          updatedBy: 'CUSTOMER',
        },
      });

      await tx.invoice.updateMany({
        where: { orderId, deletedAt: null },
        data: { status: InvoiceStatus.CANCELLED },
      });
    });

    await this.loyaltyTransactionService.refundRedemptionForCancelledOrder(
      orderId,
    );
    await this.deliveryBenefitService.restoreFreeBikeDelivery({ orderId });
    await this.refundsService.createFromPaidCancellation(orderId, cancelReason);

    await this.notificationService.createForCustomer({
      customerId,
      type: NotificationType.ORDER,
      label: 'Order Cancelled',
      title: `Order ${order.orderNumber} cancelled`,
      body: `Your order ${order.orderNumber} has been cancelled successfully.`,
      actionLabel: 'View Order',
      actionRoute: `/orders/view/${orderId}`,
      actionVariant: 'primary',
      priority: 1,
    });

    await this.cache.invalidateOrders(customerId);
    await this.cache.invalidateProfile(customerId);

    return this.findOne(customerId, orderId);
  }

  async acceptReschedule(customerId: string, orderId: string) {
    const data = await this.deliveryScheduleService.acceptReschedule(
      customerId,
      orderId,
    );
    this.orderEvents.emitOrderUpdated({
      orderId: data.id,
      orderNumber: data.orderNumber,
      status: data.orderStatus,
      statusLabel: getCustomerOrderStatusLabel(data.orderStatus),
      updatedAt: new Date().toISOString(),
      hubId: data.hubId,
      customerId: data.customerId,
    });
    await this.cache.invalidateOrders(customerId);
    return data;
  }

  async declineReschedule(customerId: string, orderId: string) {
    const data = await this.deliveryScheduleService.declineReschedule(
      customerId,
      orderId,
    );
    this.orderEvents.emitOrderUpdated({
      orderId: data.id,
      orderNumber: data.orderNumber,
      status: data.orderStatus,
      statusLabel: getCustomerOrderStatusLabel(data.orderStatus),
      updatedAt: new Date().toISOString(),
      hubId: data.hubId,
      customerId: data.customerId,
    });
    await this.cache.invalidateOrders(customerId);
    return data;
  }

  async ensureOwnedOrder(customerId: string, orderId: string) {
    const order = await this.prisma.order.findFirst({
      where: {
        customerId,
        deletedAt: null,
        ...(isUuid(orderId) ? { id: orderId } : { orderNumber: orderId }),
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    return order;
  }

  mapTimelineEvent(event: {
    id: string;
    status: OrderStatus;
    remarks: string | null;
    message?: string | null;
    updatedBy: string | null;
    updatedByRole?: string | null;
    createdAt: Date;
    updatedAt?: Date;
  }): OrderTimelineEventDto {
    const statusLabel = getCustomerOrderStatusLabel(event.status);
    const message = sanitizeCustomerTimelineMessage(
      event.status,
      event.message ?? event.remarks,
    );
    return {
      id: event.id,
      status: event.status,
      statusLabel,
      remarks: message,
      message,
      updatedBy: event.updatedBy ?? 'SYSTEM',
      updatedByRole: event.updatedByRole ?? null,
      createdAt: event.createdAt.toISOString(),
      updatedAt: (event.updatedAt ?? event.createdAt).toISOString(),
    };
  }

  private mapOrderItem(item: {
    id: string;
    productId: string;
    variantId?: string | null;
    name: string;
    productImage?: string | null;
    sku?: string | null;
    brand?: string | null;
    category?: string | null;
    productType?: string | null;
    grade?: string | null;
    variant?: string | null;
    quantity: number;
    unit: string;
    unitPrice: unknown;
    mrp?: unknown;
    gst: unknown;
    subtotal: unknown;
    product?: {
      name?: string | null;
      sku?: string | null;
      brand?: string | null;
      unit?: string | null;
      spec?: string | null;
      productType?: string | null;
      grade?: string | null;
      retailPrice?: unknown;
      category?: { name: string } | null;
      images?: Array<{ url: string }>;
      variants?: Array<{
        id: string;
        label: string;
        displayUnit?: string | null;
      }>;
    } | null;
  }): OrderItemResponseDto {
    const product = item.product;
    const productName = item.name || product?.name || 'Product';
    const productImage = normalizeMediaUrl(
      pickPreferredMediaUrl([
        item.productImage,
        ...(product?.images?.map((img) => img.url) ?? []),
      ]),
    );
    const matchedVariant = item.variantId
      ? product?.variants?.find((variant) => variant.id === item.variantId)
      : undefined;
    const variant =
      item.variant ??
      matchedVariant?.label ??
      matchedVariant?.displayUnit ??
      product?.spec ??
      null;
    const unitPrice = decimalToNumber(item.unitPrice);
    const mrp =
      item.mrp != null
        ? decimalToNumber(item.mrp)
        : product?.retailPrice != null
          ? decimalToNumber(product.retailPrice)
          : null;

    return {
      id: item.id,
      productId: item.productId,
      variantId: item.variantId ?? matchedVariant?.id ?? null,
      name: productName,
      productName,
      productImage,
      sku: item.sku ?? product?.sku ?? null,
      brand: item.brand ?? product?.brand ?? null,
      category: item.category ?? product?.category?.name ?? null,
      productType: item.productType ?? product?.productType ?? null,
      grade: item.grade ?? product?.grade ?? null,
      variant,
      quantity: item.quantity,
      unit:
        normalizeCatalogUnit(item.unit || product?.unit || '') ||
        item.unit ||
        product?.unit ||
        '',
      unitPrice,
      price: unitPrice,
      mrp,
      gst: decimalToNumber(item.gst),
      subtotal: decimalToNumber(item.subtotal),
    };
  }

  private mapListItem(order: {
    id: string;
    orderNumber: string;
    orderStatus: OrderStatus;
    grandTotal: unknown;
    paymentStatus: OrderListItemDto['paymentStatus'];
    paymentMethod: OrderListItemDto['paymentMethod'];
    createdAt: Date;
    updatedAt?: Date;
    deliveredAt?: Date | null;
    expectedDeliveryAt?: Date | null;
    isEmergency?: boolean;
    priorityOrder?: boolean;
    items: Array<Parameters<OrdersService['mapOrderItem']>[0]>;
  }): OrderListItemDto {
    const items = order.items.map((item) => this.mapOrderItem(item));
    const updatedAt = (order.updatedAt ?? order.createdAt).toISOString();
    return {
      id: order.id,
      orderNumber: order.orderNumber,
      status: order.orderStatus,
      statusLabel: getCustomerOrderStatusLabel(order.orderStatus),
      itemCount: items.length,
      items,
      grandTotal: decimalToNumber(order.grandTotal),
      paymentStatus: order.paymentStatus,
      paymentMethod: order.paymentMethod,
      createdAt: order.createdAt.toISOString(),
      updatedAt,
      version:
        Date.parse(updatedAt) || (order.updatedAt ?? order.createdAt).getTime(),
      canCancel: CANCELLABLE_STATUSES.includes(order.orderStatus),
      isEmergency: order.isEmergency ?? false,
      priorityOrder: order.priorityOrder ?? false,
      deliveredAt: order.deliveredAt?.toISOString() ?? null,
      expectedDeliveryAt: order.expectedDeliveryAt?.toISOString() ?? null,
    };
  }

  private mapCustomerRefund(
    order: Prisma.OrderGetPayload<{ include: typeof ORDER_DETAIL_INCLUDE }>,
  ) {
    const latestRequest = (order as { refundRequests?: Array<{
      id: string;
      requestedAmount: unknown;
      approvedAmount: unknown;
      reasonCode: string;
      status: string;
      providerRefundId?: string | null;
      createdAt: Date;
      updatedAt: Date;
    }> }).refundRequests?.[0];
    if (latestRequest) {
      const refunded = ['REFUNDED', 'PARTIALLY_REFUNDED'].includes(
        latestRequest.status,
      );
      const failed = ['FAILED', 'REJECTED'].includes(latestRequest.status);
      return {
        id: latestRequest.id,
        amount: decimalToNumber(
          latestRequest.approvedAmount ?? latestRequest.requestedAmount,
        ),
        reason: latestRequest.reasonCode,
        status: failed ? 'failed' : refunded ? 'credited' : 'pending',
        displayStatus: latestRequest.status.replace(/_/g, ' '),
        createdAt: latestRequest.createdAt.toISOString(),
        updatedAt: latestRequest.updatedAt.toISOString(),
      };
    }
    const latest = order.refunds?.[0];
    if (!latest) return null;
    const payment = order.payments?.[0];
    const processed =
      latest.status === 'APPROVED' && Boolean(latest.processedAt);
    const failed = latest.status === 'REJECTED';
    return {
      id: latest.id,
      amount: decimalToNumber(latest.amount),
      reason: latest.reason,
      status: failed ? 'failed' : processed ? 'credited' : 'pending',
      displayStatus: failed
        ? 'Refund failed'
        : processed
          ? 'Refund completed'
          : latest.providerRefundId
            ? 'Refund processing'
            : 'Refund requested',
      providerRefundId: latest.providerRefundId,
      createdAt: latest.createdAt.toISOString(),
      updatedAt: latest.updatedAt.toISOString(),
    };
  }

  private mapDetail(
    order: Prisma.OrderGetPayload<{ include: typeof ORDER_DETAIL_INCLUDE }>,
  ): OrderDetailResponseDto {
    const addressSnapshot =
      (order.deliveryAddress as Record<string, unknown> | null) ?? null;

    return {
      id: order.id,
      orderNumber: order.orderNumber,
      status: order.orderStatus,
      statusLabel: getCustomerOrderStatusLabel(order.orderStatus),
      subtotal: decimalToNumber(order.subtotal),
      gstAmount: decimalToNumber(order.gstAmount),
      deliveryCharge: decimalToNumber(order.deliveryCharge),
      loadingCharges: decimalToNumber(order.loadingCharges),
      unloadingCharges: decimalToNumber(order.unloadingCharges),
      discountAmount: decimalToNumber(order.discountAmount),
      grandTotal: decimalToNumber(order.grandTotal),
      notes: order.notes,
      deliveryPreferenceType: order.deliveryPreferenceType,
      scheduledDate: order.scheduledDate
        ? order.scheduledDate.toISOString().slice(0, 10)
        : null,
      scheduledSlotId: order.scheduledSlotId,
      scheduledStartAt: order.scheduledStartAt?.toISOString() ?? null,
      scheduledEndAt: order.scheduledEndAt?.toISOString() ?? null,
      deliveryCustomerRemark: order.deliveryCustomerRemark,
      deliveryCallOnArrival: order.deliveryCallOnArrival,
      deliveryLeaveAtSecurity: order.deliveryLeaveAtSecurity,
      deliveryHeavyVehicleAccess: order.deliveryHeavyVehicleAccess,
      openAreaConfirmed: order.openAreaConfirmed,
      proposedSlotId: order.proposedSlotId,
      proposedStartAt: order.proposedStartAt?.toISOString() ?? null,
      proposedEndAt: order.proposedEndAt?.toISOString() ?? null,
      rescheduleReason: order.rescheduleReason,
      deliveryPreference: mapDeliveryPreferenceView(order),
      cancelReason: order.cancelReason,
      cancelledAt: order.cancelledAt?.toISOString() ?? null,
      deliveredAt: order.deliveredAt?.toISOString() ?? null,
      canCancel: CANCELLABLE_STATUSES.includes(order.orderStatus),
      createdAt: order.createdAt.toISOString(),
      updatedAt: order.updatedAt.toISOString(),
      version: order.updatedAt.getTime(),
      customer: {
        id: order.customer.id,
        phone: order.customer.phone,
        email: order.customer.email,
        fullName: order.customer.fullName,
      },
      items: order.items.map((item) => this.mapOrderItem(item)),
      address: {
        id: order.address.id,
        label: order.address.label,
        line1:
          order.address.line1 ||
          String(addressSnapshot?.line1 ?? addressSnapshot?.address ?? ''),
        line2: order.address.line2,
        city: order.address.city,
        state: order.address.state,
        pincode: order.address.pincode,
        country: order.address.country,
      },
      payment: {
        method: order.paymentMethod,
        status: order.paymentStatus,
        provider: order.payments?.[0]?.provider ?? null,
        providerPaymentId: order.payments?.[0]?.providerPaymentId ?? null,
        providerOrderId: order.payments?.[0]?.providerOrderId ?? null,
        capturedAt: order.payments?.[0]?.capturedAt?.toISOString() ?? null,
      },
      refund: this.mapCustomerRefund(order),
      timeline: order.timeline.map((event) => this.mapTimelineEvent(event)),
      invoiceStatus: order.invoice?.status ?? null,
      invoiceNumber: order.invoice?.invoiceNumber ?? null,
      invoiceId: order.invoice?.id ?? null,
      gstInvoiceEnabled: order.gstInvoiceEnabled,
      gstAccountId: order.gstAccountId,
      gstBillingSnapshot:
        (order.gstBillingSnapshot as Record<string, unknown> | null) ?? null,
      expectedDeliveryAt: order.expectedDeliveryAt?.toISOString() ?? null,
      isEmergency: order.isEmergency,
      loyaltyPointsUsed: order.loyaltyPointsUsed,
      loyaltyRedeemedAmount: decimalToNumber(order.loyaltyPointsUsed) * 0.01,
      membershipDiscount: decimalToNumber(order.membershipDiscount),
      bulkProcurement: order.bulkOrder,
      priorityOrder: order.priorityOrder,
      driver: order.assignedDriver
        ? {
            id: order.assignedDriver.id,
            name: order.assignedDriver.name,
            phone: order.assignedDriver.phone,
            vehicleNumber:
              order.assignedVehicle?.registration ??
              order.assignedDriver.vehicle?.registration ??
              null,
            vehicleType:
              order.assignedVehicle?.vehicleType ??
              order.assignedDriver.vehicle?.vehicleType ??
              null,
          }
        : null,
      vehicle: order.assignedVehicle
        ? {
            id: order.assignedVehicle.id,
            registration: order.assignedVehicle.registration,
            vehicleType: order.assignedVehicle.vehicleType,
          }
        : null,
      driverReachedAt: order.driverReachedAt?.toISOString() ?? null,
      deliveryOtpGenerated: Boolean(order.deliveryOtpGeneratedAt),
      deliveryOtpGeneratedAt:
        order.deliveryOtpGeneratedAt?.toISOString() ?? null,
      deliveryOtpVerified: order.deliveryOtpVerified,
      deliveryCompletedAt: order.deliveryCompletedAt?.toISOString() ?? null,
    };
  }
}
