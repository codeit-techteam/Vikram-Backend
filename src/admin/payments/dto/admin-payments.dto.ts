import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { GatewayPaymentStatus } from '../../../../generated/prisma/client';

export class AdminPaymentsQueryDto {
  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ example: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ enum: GatewayPaymentStatus })
  @IsOptional()
  @IsEnum(GatewayPaymentStatus)
  status?: GatewayPaymentStatus;

  @ApiPropertyOptional({
    description: 'Search order number / Razorpay payment or order id',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @ApiPropertyOptional({ example: '2026-12-01' })
  @IsOptional()
  @IsString()
  fromDate?: string;

  @ApiPropertyOptional({ example: '2026-12-31' })
  @IsOptional()
  @IsString()
  toDate?: string;
}

export class AdminCreatePaymentRefundDto {
  @ApiPropertyOptional({
    description: 'Partial refund in paise. Defaults to full captured amount.',
    example: 50000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsPositive()
  amountPaise?: number;

  @ApiProperty({ example: 'Customer cancelled after capture' })
  @IsString()
  @MaxLength(300)
  reason!: string;

  @ApiPropertyOptional({
    description: 'Client-supplied idempotency key for safe retries',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  idempotencyKey?: string;
}

export class AdminPaymentIdParamDto {
  @ApiProperty()
  @IsUUID()
  id!: string;
}
