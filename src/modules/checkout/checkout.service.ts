import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../common/database/prisma.service';
import { CartService } from '../cart/cart.service';
import { LoyaltyService } from '../loyalty/loyalty.service';
import { LoyaltyTransactionService } from '../loyalty/loyalty-transaction.service';
import {
  calculateEarnCashbackInr,
  calculateEarnPoints,
  calculateMaxRedeemablePoints,
} from '../loyalty/loyalty.constants';
import { decimalToNumber, toMoney } from '../../common/shopping/pricing.util';
import { CoverageService } from '../coverage/coverage.service';
import { DeliveryService } from '../delivery/delivery.service';
import { DeliveryPricingService } from '../delivery/delivery-pricing.service';
import { DeliveryOptionsService } from '../delivery/delivery-options.service';
import { randomUUID } from 'crypto';
import {
  CheckoutAddressDto,
  CheckoutResponseDto,
  PrepareCheckoutDto,
} from './dto/checkout.dto';

const LOADING_CHARGE = 0;
const UNLOADING_CHARGE = 0;
const FREE_DELIVERY_THRESHOLD = 5000;

@Injectable()
export class CheckoutService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cartService: CartService,
    private readonly loyaltyService: LoyaltyService,
    private readonly loyaltyTransactionService: LoyaltyTransactionService,
    private readonly coverageService: CoverageService,
    private readonly deliveryService: DeliveryService,
    private readonly deliveryPricingService: DeliveryPricingService,
    private readonly deliveryOptionsService: DeliveryOptionsService,
  ) {}

  async getCheckout(
    customerId: string,
    addressId?: string,
    loyaltyPointsToRedeem?: number,
  ): Promise<CheckoutResponseDto> {
    return this.prepareCheckout(customerId, {
      addressId,
      loyaltyPointsToRedeem,
    });
  }

  async prepareCheckout(
    customerId: string,
    dto: PrepareCheckoutDto,
  ): Promise<CheckoutResponseDto> {
    const cart = await this.cartService.getCartForCheckout(customerId);

    if (cart.items.length === 0) {
      throw new BadRequestException('Cart is empty');
    }

    for (const item of cart.items) {
      const available = await this.cartService.getAvailableStock(
        item.productId,
        item.variantId ?? undefined,
      );
      if (available <= 0) {
        throw new BadRequestException(
          `"${item.product.name}" is out of stock. Available quantity: 0.`,
        );
      }
      if (item.quantity > available) {
        throw new BadRequestException(
          `Insufficient stock for "${item.product.name}". Available: ${available}, requested: ${item.quantity}`,
        );
      }
    }

    const address = await this.resolveAddress(customerId, dto.addressId);
    const routing = await this.coverageService.routeOrder(
      {
        latitude: address.latitude,
        longitude: address.longitude,
        pincode: address.pincode,
      },
      cart.items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
    );
    const nearestHub = routing.assignableHub ?? routing.nearestEligibleHub;
    const inCoverage = Boolean(routing.nearestEligibleHub);
    const hubAvailable = Boolean(routing.assignableHub);
    if (inCoverage && !hubAvailable && routing.reason === 'INVENTORY_UNAVAILABLE') {
      throw new BadRequestException(
        'No eligible fulfilment hub currently has enough stock for this cart.',
      );
    }
    const deliveryPreview =
      address.latitude != null && address.longitude != null
        ? await this.deliveryService.calculateEta({
            latitude: address.latitude,
            longitude: address.longitude,
            pincode: address.pincode,
            cartItems: cart.items.map((i) => ({
              productId: i.productId,
              quantity: i.quantity,
            })),
          })
        : null;

    const distanceKm =
      nearestHub && Number.isFinite(nearestHub.distanceKm)
        ? Number(nearestHub.distanceKm)
        : 0;

    const [loyaltySummary, redeemablePoints, priced] = await Promise.all([
      this.loyaltyService.getLoyaltySummary(customerId),
      this.loyaltyService.getRedeemablePoints(customerId),
      this.deliveryPricingService.calculateFromCart({
        cartItems: cart.items.map((i) => ({
          productId: i.productId,
          quantity: i.quantity,
        })),
        distanceKm,
        customerId,
        applyFreeBikeBenefit: true,
      }),
    ]);

    if (priced.requiresBulkQuote) {
      throw new BadRequestException(
        priced.message ??
          'Your order requires a bulk delivery quote. Please use Bulk Enquiry.',
      );
    }

    if (!priced.available && distanceKm > 0) {
      throw new BadRequestException(
        priced.message ??
          'Delivery pricing unavailable for this vehicle/distance',
      );
    }

    const vehicleType = priced.vehicleType;

    const membershipDiscount = 0;

    const loadingCharges = LOADING_CHARGE;
    const unloadingCharges = UNLOADING_CHARGE;

    const thresholdFree = cart.subtotal >= FREE_DELIVERY_THRESHOLD;

    // Server-calculated — never trust client-supplied deliveryCharge
    const deliveryCharge = thresholdFree ? 0 : priced.deliveryCharge;
    const bikeDeliveryFree = thresholdFree || priced.freeDeliveryApplied;
    const companyAbsorbedDelivery = thresholdFree
      ? 0
      : priced.companyAbsorbedDelivery;
    const freeBikeDeliveriesRemaining = priced.freeBikeDeliveriesRemaining ?? 0;
    const freeDeliveryApplied = !thresholdFree && priced.freeDeliveryApplied;

    const orderValueBeforeLoyalty = toMoney(
      cart.subtotal +
        cart.gstAmount +
        deliveryCharge +
        loadingCharges +
        unloadingCharges -
        membershipDiscount,
    );

    const maxRedeemablePoints = calculateMaxRedeemablePoints(
      orderValueBeforeLoyalty,
      redeemablePoints,
    );

    const requestedLoyaltyPoints = dto.loyaltyPointsToRedeem ?? 0;
    let loyaltyUsed = 0;
    let loyaltyDiscount = 0;
    let loyaltyMessage: string | undefined;

    if (requestedLoyaltyPoints > 0) {
      const validation = this.loyaltyTransactionService.validateRedemption({
        requestedPoints: requestedLoyaltyPoints,
        orderValueInr: orderValueBeforeLoyalty,
        availablePoints: redeemablePoints,
      });
      loyaltyUsed = validation.allowedPoints;
      loyaltyDiscount = validation.discountAmount;
      loyaltyMessage = validation.message;
    } else {
      const preview = this.loyaltyTransactionService.validateRedemption({
        requestedPoints: 0,
        orderValueInr: orderValueBeforeLoyalty,
        availablePoints: redeemablePoints,
        soft: true,
      });
      loyaltyMessage = preview.message;
    }

    const adjustedGrandTotal = toMoney(
      Math.max(0, orderValueBeforeLoyalty - loyaltyDiscount),
    );

    const eligibleEarnAmount = Math.max(0, cart.subtotal - membershipDiscount);
    const estimatedEarnPoints = calculateEarnPoints(eligibleEarnAmount);
    const estimatedEarnValue = calculateEarnCashbackInr(eligibleEarnAmount);

    const deliveryOptions = await this.deliveryOptionsService.buildOptions({
      serviceable: deliveryPreview?.serviceable ?? inCoverage,
      unavailableReason: inCoverage
        ? null
        : "We currently don't deliver to this location.",
      hubId: nearestHub?.id ?? null,
      hubName: nearestHub?.name ?? null,
      workingHours: nearestHub?.workingHours ?? null,
      vehicleType: vehicleType ?? deliveryPreview?.deliveryVehicleType ?? null,
      vehicleDisplayName:
        priced.vehicleDisplayName ??
        deliveryPreview?.deliveryVehicleDisplayName ??
        null,
      vehicleImageUrl:
        priced.vehicleImageUrl ??
        deliveryPreview?.deliveryVehicleImageUrl ??
        null,
      logisticsType: deliveryPreview?.deliveryLogisticsType ?? null,
      splitDelivery: Boolean(
        priced.multiVehicle || (priced.vehicleCount ?? 1) > 1,
      ),
      etaMinMinutes:
        deliveryPreview?.etaMinMinutes ?? deliveryPreview?.deliveryETA ?? null,
      etaMaxMinutes: deliveryPreview?.etaMaxMinutes ?? null,
      etaLabel: deliveryPreview?.deliveryMessage ?? null,
      customerId,
    });

    const quoteCreatedAt = new Date();
    const quoteExpiresAt = new Date(quoteCreatedAt.getTime() + 15 * 60 * 1000);

    return {
      quoteId: randomUUID(),
      quoteCreatedAt: quoteCreatedAt.toISOString(),
      quoteExpiresAt: quoteExpiresAt.toISOString(),
      address,
      items: cart.items,
      subtotal: cart.subtotal,
      gstAmount: cart.gstAmount,
      deliveryCharge,
      grandTotal: adjustedGrandTotal,
      itemCount: cart.itemCount,
      serviceable: deliveryPreview?.serviceable ?? inCoverage,
      deliveryETA: deliveryPreview?.deliveryETA ?? 0,
      deliveryEtaMinMinutes: deliveryPreview?.etaMinMinutes,
      deliveryEtaMaxMinutes: deliveryPreview?.etaMaxMinutes,
      deliveryLogisticsType: deliveryPreview?.deliveryLogisticsType ?? null,
      deliveryPreparationMinutes:
        deliveryPreview?.timing?.preparationMinutes ?? null,
      deliveryLoadingMinutes: deliveryPreview?.timing?.loadingMinutes ?? null,
      deliveryTravelMinutes: deliveryPreview?.timing?.travelMinutes ?? null,
      deliveryUnloadingMinutes:
        deliveryPreview?.timing?.unloadingMinutes ?? null,
      deliveryMessage:
        deliveryPreview?.deliveryMessage ?? 'Delivery details unavailable',
      deliveringBy: deliveryPreview?.deliveringBy ?? null,
      fulfillmentHubName: inCoverage ? (nearestHub?.name ?? null) : null,
      readinessMessage: !inCoverage
        ? 'Delivery is currently unavailable at this location.'
        : hubAvailable
          ? 'Ready for order placement'
          : 'Some items may need extra time — you can still place your order',
      paymentMethod: 'CASH',
      notes: dto.notes ?? null,
      membershipDiscount,
      loyaltyPoints: loyaltySummary.availablePoints,
      redeemablePoints,
      maxRedeemablePoints,
      loyaltyUsed,
      loyaltyDiscount,
      loyaltyAvailableValue: loyaltySummary.availableValue,
      pointValueInr: loyaltySummary.pointValueInr,
      minRedeemOrderValue: loyaltySummary.minRedeemOrderValue,
      redemptionEligible:
        orderValueBeforeLoyalty >= loyaltySummary.minRedeemOrderValue,
      loyaltyMessage: loyaltyMessage ?? null,
      estimatedEarnPoints,
      estimatedEarnValue,
      discount: membershipDiscount + loyaltyDiscount,
      loadingCharges,
      unloadingCharges,
      bikeDeliveryFree,
      companyAbsorbedDelivery,
      freeBikeDeliveriesRemaining,
      deliveryVehicleType: vehicleType ?? undefined,
      deliveryVehicleDisplayName: priced.vehicleDisplayName,
      deliveryVehicleImageUrl: priced.vehicleImageUrl ?? undefined,
      deliveryDistanceKm: distanceKm,
      deliveryListPrice: priced.listPrice,
      deliveryPricingRuleId: priced.pricingRuleId,
      deliveryPricingVersion: priced.pricingVersion,
      freeDeliveryApplied,
      freeBikeDeliveriesAllowed: priced.freeBikeDeliveriesAllowed ?? null,
      freeBikeDeliveriesUsed: priced.freeBikeDeliveriesUsed ?? null,
      deliveryVehicleCount: priced.vehicleCount,
      deliveryTotalWeightKg: priced.totalWeightKg,
      deliveryTotalVolumeCft: priced.totalVolumeCft,
      deliveryTotalQuantity: priced.totalQuantity,
      deliveryCapacityUsed: priced.capacityUsed,
      deliveryCapacityLimit: priced.capacityLimit,
      deliveryCapacityUtilizationPercent: priced.capacityUtilizationPercent,
      deliveryFreeReason: priced.freeDeliveryReason,
      deliveryRequiresBulkQuote: priced.requiresBulkQuote,
      deliveryMultiVehicle: priced.multiVehicle,
      deliverySelectionReason: priced.selectionReason ?? null,
      deliveryBreakdown: priced.breakdown ?? null,
      deliveryOptions,
    };
  }

  async resolveAddress(
    customerId: string,
    addressId?: string,
  ): Promise<CheckoutAddressDto> {
    const address = addressId
      ? await this.prisma.address.findFirst({
          where: { id: addressId, customerId, deletedAt: null },
        })
      : ((await this.prisma.address.findFirst({
          where: { customerId, deletedAt: null, isDefault: true },
        })) ??
        (await this.prisma.address.findFirst({
          where: { customerId, deletedAt: null },
          orderBy: { createdAt: 'desc' },
        })));

    if (!address) {
      throw new NotFoundException(
        'No delivery address found. Please add an address before checkout.',
      );
    }

    return {
      id: address.id,
      label: address.label,
      line1: address.line1,
      line2: address.line2,
      city: address.city,
      state: address.state,
      pincode: address.pincode,
      latitude:
        address.latitude != null ? decimalToNumber(address.latitude) : null,
      longitude:
        address.longitude != null ? decimalToNumber(address.longitude) : null,
      isDefault: address.isDefault,
    };
  }

  async findNearestHubWithStock(
    address: CheckoutAddressDto,
    items: Array<{ productId: string; quantity: number }>,
  ) {
    const decision = await this.routeHubForAddress(address, items);
    return decision.assignableHub ?? decision.nearestEligibleHub;
  }

  async routeHubForAddress(
    address: CheckoutAddressDto,
    items: Array<{ productId: string; quantity: number }> = [],
  ) {
    return this.coverageService.routeOrder(
      {
        latitude: address.latitude,
        longitude: address.longitude,
        pincode: address.pincode,
      },
      items,
    );
  }
}
