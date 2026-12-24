import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
} from '../../../../generated/prisma/client';
import { DELIVERY_PREFERENCE_TYPES } from '../../delivery/delivery-preference.constants';

export class PlaceOrderDto {
  @ApiPropertyOptional({
    description: 'Delivery address UUID. Defaults to customer default address.',
    format: 'uuid',
    example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
  })
  @IsOptional()
  @IsUUID()
  addressId?: string;

  @ApiPropertyOptional({
    example: 'Please call before delivery',
    maxLength: 250,
  })
  @IsOptional()
  @IsString()
  @MaxLength(250)
  notes?: string;

  @ApiPropertyOptional({
    enum: DELIVERY_PREFERENCE_TYPES,
    example: 'ASAP',
  })
  @IsOptional()
  @IsEnum(DELIVERY_PREFERENCE_TYPES)
  deliveryPreferenceType?: (typeof DELIVERY_PREFERENCE_TYPES)[number];

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  scheduledSlotId?: string;

  @ApiPropertyOptional({ maxLength: 250 })
  @IsOptional()
  @IsString()
  @MaxLength(250)
  deliveryCustomerRemark?: string;

  @ApiPropertyOptional({ description: 'Structured: call on arrival' })
  @IsOptional()
  @IsBoolean()
  deliveryCallOnArrival?: boolean;

  @ApiPropertyOptional({ description: 'Structured: leave at security' })
  @IsOptional()
  @IsBoolean()
  deliveryLeaveAtSecurity?: boolean;

  @ApiPropertyOptional({ description: 'Structured: heavy vehicle access' })
  @IsOptional()
  @IsBoolean()
  deliveryHeavyVehicleAccess?: boolean;

  @ApiPropertyOptional({
    description:
      'Required true when the quoted vehicle needs site open-area access',
  })
  @IsOptional()
  @IsBoolean()
  openAreaConfirmed?: boolean;

  @ApiPropertyOptional({
    description: 'Customer accepted the delivery terms shown at checkout',
  })
  @IsOptional()
  @IsBoolean()
  deliveryTermsAccepted?: boolean;

  @ApiPropertyOptional({ example: '2026-09-30', maxLength: 40 })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  deliveryTermsVersion?: string;

  @ApiPropertyOptional({
    enum: PaymentMethod,
    example: PaymentMethod.CASH,
    description: 'CASH (COD), MANUAL, or RAZORPAY (online checkout)',
    default: PaymentMethod.CASH,
  })
  @IsOptional()
  @IsEnum(PaymentMethod)
  paymentMethod?: PaymentMethod;

  @ApiPropertyOptional({
    example: 500,
    description: 'Loyalty points to redeem (min 500, max 30% of order value)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  loyaltyPointsToRedeem?: number;

  @ApiPropertyOptional({
    description:
      'When true, attach a verified GST account for business invoicing',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  gstInvoiceEnabled?: boolean;

  @ApiPropertyOptional({
    description:
      'Customer GST account UUID. Required when gstInvoiceEnabled is true.',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID()
  gstAccountId?: string;

  @ApiPropertyOptional({
    description: 'Quote ID returned by checkout preview. Optional for older apps.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  quoteId?: string;

  @ApiPropertyOptional({
    description: 'Quote expiry timestamp from checkout preview.',
  })
  @IsOptional()
  @IsString()
  quoteExpiresAt?: string;

  @ApiPropertyOptional({
    description:
      'Grand total shown to the customer. Order placement rejects if the live total changed.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  expectedGrandTotal?: number;
}

export class OrderItemResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  productId!: string;

  @ApiPropertyOptional()
  variantId?: string | null;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  productName!: string;

  @ApiPropertyOptional()
  productImage?: string | null;

  @ApiPropertyOptional()
  sku?: string | null;

  @ApiPropertyOptional()
  brand?: string | null;

  @ApiPropertyOptional()
  category?: string | null;

  @ApiPropertyOptional()
  variant?: string | null;

  @ApiProperty()
  quantity!: number;

  @ApiProperty()
  unit!: string;

  @ApiProperty({ example: 425 })
  unitPrice!: number;

  @ApiProperty({ example: 425 })
  price!: number;

  @ApiPropertyOptional({ example: 450 })
  mrp?: number | null;

  @ApiProperty({ example: 18 })
  gst!: number;

  @ApiProperty({ example: 850 })
  subtotal!: number;
}

export class OrderTimelineResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ enum: OrderStatus })
  status!: OrderStatus;

  @ApiPropertyOptional()
  remarks?: string | null;

  @ApiPropertyOptional()
  updatedBy?: string | null;

  @ApiProperty()
  createdAt!: string;
}

export class OrderHubSummaryDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  code!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  city!: string;
}

export class OrderAddressSnapshotDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  line1!: string;

  @ApiPropertyOptional()
  line2?: string | null;

  @ApiProperty()
  city!: string;

  @ApiProperty()
  state!: string;

  @ApiProperty()
  pincode!: string;
}

export class OrderResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ example: 'BJW-2026-000001' })
  orderNumber!: string;

  @ApiProperty({ enum: OrderStatus })
  orderStatus!: OrderStatus;

  @ApiProperty({ enum: PaymentMethod })
  paymentMethod!: PaymentMethod;

  @ApiProperty({ enum: PaymentStatus })
  paymentStatus!: PaymentStatus;

  @ApiProperty({ example: 850 })
  subtotal!: number;

  @ApiProperty({ example: 153 })
  gstAmount!: number;

  @ApiProperty({ example: 150 })
  deliveryCharge!: number;

  @ApiProperty({ example: 1153 })
  grandTotal!: number;

  @ApiPropertyOptional()
  notes?: string | null;

  @ApiPropertyOptional({ example: 'ASAP' })
  deliveryPreferenceType?: string;

  @ApiPropertyOptional()
  scheduledDate?: string | null;

  @ApiPropertyOptional()
  scheduledSlotId?: string | null;

  @ApiPropertyOptional()
  scheduledStartAt?: string | null;

  @ApiPropertyOptional()
  scheduledEndAt?: string | null;

  @ApiPropertyOptional()
  deliveryCustomerRemark?: string | null;

  @ApiPropertyOptional()
  deliveryCallOnArrival?: boolean;

  @ApiPropertyOptional()
  deliveryLeaveAtSecurity?: boolean;

  @ApiPropertyOptional()
  deliveryTermsAccepted?: boolean;

  @ApiPropertyOptional()
  deliveryTermsVersion?: string | null;

  @ApiPropertyOptional()
  deliveryTermsAcceptedAt?: string | null;

  @ApiPropertyOptional()
  deliveryHeavyVehicleAccess?: boolean;

  @ApiPropertyOptional({ nullable: true })
  openAreaConfirmed?: boolean | null;

  @ApiPropertyOptional({ type: Object })
  deliveryPreference?: Record<string, unknown> | null;

  @ApiProperty({ type: OrderAddressSnapshotDto })
  address!: OrderAddressSnapshotDto;

  @ApiPropertyOptional({
    type: OrderHubSummaryDto,
    nullable: true,
    deprecated: true,
  })
  hub?: OrderHubSummaryDto | null;

  @ApiProperty({ type: [OrderItemResponseDto] })
  items!: OrderItemResponseDto[];

  @ApiProperty({ type: [OrderTimelineResponseDto] })
  timeline!: OrderTimelineResponseDto[];

  @ApiPropertyOptional()
  gstInvoiceEnabled?: boolean;

  @ApiPropertyOptional({ nullable: true })
  gstAccountId?: string | null;

  @ApiPropertyOptional({ nullable: true, type: Object })
  gstBillingSnapshot?: Record<string, unknown> | null;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty()
  updatedAt!: string;
}
