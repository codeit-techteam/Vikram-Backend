import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export const WHATSAPP_DEPARTMENTS = [
  'PROCUREMENT',
  'ADMIN',
  'OPERATIONS',
  'MANAGEMENT',
  'OTHER',
] as const;

export const WHATSAPP_NOTIFICATION_TYPES = ['BULK_PROCUREMENT'] as const;

export class UpsertWhatsappRecipientDto {
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  name!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(8)
  countryCode!: string;

  @IsString()
  @MinLength(6)
  @MaxLength(20)
  phoneNumber!: string;

  @IsIn(WHATSAPP_DEPARTMENTS)
  department!: (typeof WHATSAPP_DEPARTMENTS)[number];

  @IsIn(WHATSAPP_NOTIFICATION_TYPES)
  notificationType!: (typeof WHATSAPP_NOTIFICATION_TYPES)[number];

  @IsBoolean()
  isActive!: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @IsBoolean()
  confirmStopNotifications?: boolean;
}

export class UpdateWhatsappRecipientStatusDto {
  @IsBoolean()
  isActive!: boolean;

  @IsOptional()
  @IsBoolean()
  confirmStopNotifications?: boolean;
}

export class ArchiveWhatsappRecipientQueryDto {
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  confirmStopNotifications?: boolean;
}

export class ConfirmNotificationActionDto {
  @IsBoolean()
  confirm!: boolean;
}
