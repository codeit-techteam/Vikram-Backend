import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { OrderStatus } from '../../../../generated/prisma/client';

export enum OrderStatusGroup {
  ACTIVE = 'active',
}

/** Customer-visible in-progress statuses (excludes delivered / cancelled). */
export const ACTIVE_ORDER_STATUSES: OrderStatus[] = [
  OrderStatus.PENDING,
  OrderStatus.CONFIRMED,
  OrderStatus.HUB_ASSIGNED,
  OrderStatus.AWAITING_HUB_ALLOCATION,
  OrderStatus.ACCEPTED_BY_HUB,
  OrderStatus.PICKING,
  OrderStatus.PROCESSING,
  OrderStatus.PACKED,
  OrderStatus.READY_FOR_DISPATCH,
  OrderStatus.DRIVER_ASSIGNED,
  OrderStatus.OUT_FOR_DELIVERY,
  OrderStatus.DISPATCHED,
  OrderStatus.RESCHEDULE_REQUESTED,
];

export class OrderListQueryDto {
  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @ApiPropertyOptional({ enum: OrderStatus })
  @IsOptional()
  @IsEnum(OrderStatus)
  status?: OrderStatus;

  @ApiPropertyOptional({
    enum: OrderStatusGroup,
    description: 'Convenience filter for in-progress orders',
  })
  @IsOptional()
  @IsEnum(OrderStatusGroup)
  statusGroup?: OrderStatusGroup;

  @ApiPropertyOptional({
    description: 'Search by order number, product name, or brand (list cards)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  search?: string;

  @ApiPropertyOptional({
    description: 'Filter orders created on/after this ISO date',
    example: '2026-01-01',
  })
  @IsOptional()
  @IsDateString()
  fromDate?: string;

  @ApiPropertyOptional({
    description: 'Filter orders created on/before this ISO date',
    example: '2026-12-31',
  })
  @IsOptional()
  @IsDateString()
  toDate?: string;
}
