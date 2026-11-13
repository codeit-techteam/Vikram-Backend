import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';

export class VerifyGstinDto {
  @ApiProperty({ example: '27AAACR5055K1Z7', minLength: 15, maxLength: 15 })
  @IsString()
  @Length(15, 15)
  @Matches(/^[0-9A-Za-z]{15}$/, {
    message: 'GSTIN must be 15 alphanumeric characters',
  })
  gstin!: string;
}

export class CreateGstAccountDto {
  @ApiProperty({ example: '27AAACR5055K1Z7' })
  @IsString()
  @Length(15, 15)
  gstin!: string;

  @ApiProperty({
    description:
      'Token returned by POST /customer/gst/verify. Required — client verifiedData is never trusted.',
  })
  @IsString()
  @MaxLength(120)
  verificationToken!: string;

  @ApiPropertyOptional({
    description: 'Set this account as the default GST billing account',
  })
  @IsOptional()
  @IsBoolean()
  setAsDefault?: boolean;
}

export class UpdateGstAccountDto {
  @ApiPropertyOptional({
    description: 'Optional customer-facing trade name override (display only)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  tradeName?: string;

  @ApiPropertyOptional({
    description:
      'If provided, GSTIN change requires a fresh verificationToken from /verify',
  })
  @IsOptional()
  @IsString()
  @Length(15, 15)
  gstin?: string;

  @ApiPropertyOptional({
    description: 'Required when changing GSTIN',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  verificationToken?: string;
}

export class GstVerificationResponseDto {
  @ApiProperty()
  gstin!: string;

  @ApiPropertyOptional({ nullable: true })
  legalName!: string | null;

  @ApiPropertyOptional({ nullable: true })
  tradeName!: string | null;

  @ApiPropertyOptional({ nullable: true })
  registrationStatus!: string | null;

  @ApiPropertyOptional({ nullable: true })
  registrationDate!: string | null;

  @ApiPropertyOptional({ nullable: true })
  businessType!: string | null;

  @ApiPropertyOptional({ nullable: true })
  taxpayerType!: string | null;

  @ApiPropertyOptional({ nullable: true })
  registeredAddress!: string | null;

  @ApiPropertyOptional({ nullable: true })
  principalPlaceOfBusiness!: string | null;

  @ApiPropertyOptional({ nullable: true })
  state!: string | null;

  @ApiPropertyOptional({ nullable: true })
  stateCode!: string | null;

  @ApiPropertyOptional({ nullable: true })
  panNumber!: string | null;

  @ApiProperty()
  verified!: boolean;

  @ApiProperty()
  verifiedAt!: string;

  @ApiProperty()
  verificationProvider!: string;

  @ApiPropertyOptional({ nullable: true })
  providerReference!: string | null;

  @ApiProperty({
    description: 'Pass this token to POST /customer/gst/accounts to save',
  })
  verificationToken!: string;
}

export class GstAccountResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  gstin!: string;

  @ApiProperty()
  legalName!: string;

  @ApiPropertyOptional({ nullable: true })
  tradeName!: string | null;

  @ApiPropertyOptional({ nullable: true })
  businessType!: string | null;

  @ApiPropertyOptional({ nullable: true })
  taxpayerType!: string | null;

  @ApiPropertyOptional({ nullable: true })
  registrationStatus!: string | null;

  @ApiPropertyOptional({ nullable: true })
  registrationDate!: string | null;

  @ApiPropertyOptional({ nullable: true })
  registeredAddress!: string | null;

  @ApiPropertyOptional({ nullable: true })
  principalPlaceOfBusiness!: string | null;

  @ApiPropertyOptional({ nullable: true })
  state!: string | null;

  @ApiPropertyOptional({ nullable: true })
  stateCode!: string | null;

  @ApiPropertyOptional({ nullable: true })
  panNumber!: string | null;

  @ApiProperty()
  verificationStatus!: string;

  @ApiPropertyOptional({ nullable: true })
  verifiedAt!: string | null;

  @ApiPropertyOptional({ nullable: true })
  verificationProvider!: string | null;

  @ApiPropertyOptional({ nullable: true })
  providerReference!: string | null;

  @ApiProperty()
  isDefault!: boolean;

  @ApiProperty()
  isArchived!: boolean;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty()
  updatedAt!: string;
}

export class SelectGstAccountParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  id!: string;
}
