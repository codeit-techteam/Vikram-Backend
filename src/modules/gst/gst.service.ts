import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  GstVerificationStatus,
  Prisma,
} from '../../../generated/prisma/client';
import { CacheService } from '../../common/cache/cache.service';
import { PrismaService } from '../../common/database/prisma.service';
import {
  CreateGstAccountDto,
  GstAccountResponseDto,
  GstVerificationResponseDto,
  UpdateGstAccountDto,
} from './dto/gst.dto';
import { SurepassGstService } from './surepass/surepass-gst.service';
import {
  NormalizedGstVerification,
  SurepassGstError,
} from './surepass/surepass-gst.types';
import { normalizeGstin, validateGstinFormat } from './utils/gstin.util';

type DbClient = Prisma.TransactionClient | PrismaService;

const VERIFY_SESSION_TTL_SEC = 15 * 60;

type GstVerifySession = {
  customerId: string;
  verification: NormalizedGstVerification;
  createdAt: string;
};

export type OrderGstBillingSnapshot = {
  gstAccountId: string;
  gstin: string;
  legalName: string;
  tradeName: string | null;
  registeredAddress: string | null;
  state: string | null;
  stateCode: string | null;
  panNumber: string | null;
  businessType: string | null;
  taxpayerType: string | null;
  registrationStatus: string | null;
  verificationStatus: string;
  verifiedAt: string | null;
  verificationProvider: string | null;
  providerReference: string | null;
  invoiceEligible: boolean;
  snapshottedAt: string;
};

@Injectable()
export class GstService {
  private readonly logger = new Logger(GstService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheService,
    private readonly surepass: SurepassGstService,
  ) {}

  async verifyGstin(
    customerId: string,
    rawGstin: string,
  ): Promise<GstVerificationResponseDto> {
    const format = validateGstinFormat(rawGstin);
    if (!format.valid) {
      throw new BadRequestException(format.message ?? 'Invalid GSTIN');
    }

    let verification: NormalizedGstVerification;
    try {
      verification = await this.surepass.verifyGstin(format.gstin);
    } catch (error) {
      await this.writeAudit(customerId, format.gstin, false, error);
      throw this.mapProviderError(error);
    }

    await this.writeAudit(customerId, format.gstin, true, null, verification);

    const verificationToken = randomUUID();
    const session: GstVerifySession = {
      customerId,
      verification,
      createdAt: new Date().toISOString(),
    };
    await this.cache.set(
      this.sessionKey(verificationToken),
      session,
      VERIFY_SESSION_TTL_SEC,
    );

    return {
      gstin: verification.gstin,
      legalName: verification.legalName,
      tradeName: verification.tradeName,
      registrationStatus: verification.registrationStatus,
      registrationDate: verification.registrationDate,
      businessType: verification.businessType,
      taxpayerType: verification.taxpayerType,
      registeredAddress: verification.registeredAddress,
      principalPlaceOfBusiness: verification.principalPlaceOfBusiness,
      state: verification.state,
      stateCode: verification.stateCode,
      panNumber: verification.panNumber,
      verified: true,
      verifiedAt: verification.verifiedAt,
      verificationProvider: verification.verificationProvider,
      providerReference: verification.providerReference,
      verificationToken,
    };
  }

  async listAccounts(customerId: string): Promise<GstAccountResponseDto[]> {
    const rows = await this.prisma.customerGstAccount.findMany({
      where: { customerId, isArchived: false },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });
    return rows.map((row) => this.mapAccount(row));
  }

  async getAccount(
    customerId: string,
    id: string,
  ): Promise<GstAccountResponseDto> {
    const row = await this.findOwned(customerId, id);
    return this.mapAccount(row);
  }

  async createAccount(
    customerId: string,
    dto: CreateGstAccountDto,
  ): Promise<GstAccountResponseDto> {
    const format = validateGstinFormat(dto.gstin);
    if (!format.valid) {
      throw new BadRequestException(format.message ?? 'Invalid GSTIN');
    }

    const session = await this.requireSession(
      customerId,
      dto.verificationToken,
      format.gstin,
    );

    const existing = await this.prisma.customerGstAccount.findFirst({
      where: { customerId, gstin: format.gstin },
    });

    if (existing && !existing.isArchived) {
      throw new ConflictException(
        'This GSTIN is already saved on your account',
      );
    }

    const makeDefault =
      dto.setAsDefault === true ||
      (await this.prisma.customerGstAccount.count({
        where: { customerId, isArchived: false },
      })) === 0;

    const row = await this.prisma.$transaction(async (tx) => {
      if (makeDefault) {
        await tx.customerGstAccount.updateMany({
          where: { customerId, isArchived: false, isDefault: true },
          data: { isDefault: false },
        });
      }

      if (existing?.isArchived) {
        return tx.customerGstAccount.update({
          where: { id: existing.id },
          data: {
            ...this.verificationToAccountData(session.verification),
            isArchived: false,
            archivedAt: null,
            isDefault: makeDefault,
          },
        });
      }

      return tx.customerGstAccount.create({
        data: {
          customerId,
          ...this.verificationToAccountData(session.verification),
          isDefault: makeDefault,
        },
      });
    });

    if (makeDefault) {
      await this.syncProfileDefault(customerId, row);
    }

    await this.cache.del(this.sessionKey(dto.verificationToken));
    await this.invalidateProfileCache(customerId);

    return this.mapAccount(row);
  }

  async updateAccount(
    customerId: string,
    id: string,
    dto: UpdateGstAccountDto,
  ): Promise<GstAccountResponseDto> {
    const row = await this.findOwned(customerId, id, { allowArchived: false });

    if (dto.gstin && normalizeGstin(dto.gstin) !== row.gstin) {
      if (!dto.verificationToken) {
        throw new BadRequestException(
          'Changing GSTIN requires a fresh verificationToken from /customer/gst/verify',
        );
      }
      const format = validateGstinFormat(dto.gstin);
      if (!format.valid) {
        throw new BadRequestException(format.message ?? 'Invalid GSTIN');
      }

      const session = await this.requireSession(
        customerId,
        dto.verificationToken,
        format.gstin,
      );

      const clash = await this.prisma.customerGstAccount.findFirst({
        where: {
          customerId,
          gstin: format.gstin,
          id: { not: id },
          isArchived: false,
        },
      });
      if (clash) {
        throw new ConflictException(
          'Another active GST account already uses this GSTIN',
        );
      }

      const updated = await this.prisma.customerGstAccount.update({
        where: { id },
        data: {
          ...this.verificationToAccountData(session.verification),
          ...(dto.tradeName !== undefined
            ? { tradeName: dto.tradeName.trim() || null }
            : {}),
        },
      });

      await this.cache.del(this.sessionKey(dto.verificationToken));
      if (updated.isDefault) {
        await this.syncProfileDefault(customerId, updated);
      }
      await this.invalidateProfileCache(customerId);
      return this.mapAccount(updated);
    }

    // Only non-provider fields are editable without re-verification.
    if (dto.tradeName === undefined) {
      throw new BadRequestException('No editable fields provided');
    }

    const updated = await this.prisma.customerGstAccount.update({
      where: { id },
      data: { tradeName: dto.tradeName.trim() || null },
    });

    if (updated.isDefault) {
      await this.syncProfileDefault(customerId, updated);
    }
    await this.invalidateProfileCache(customerId);
    return this.mapAccount(updated);
  }

  async setDefault(
    customerId: string,
    id: string,
  ): Promise<GstAccountResponseDto> {
    const row = await this.findOwned(customerId, id, { allowArchived: false });
    if (row.verificationStatus !== GstVerificationStatus.VERIFIED) {
      throw new BadRequestException(
        'Only a verified GST account can be set as default',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.customerGstAccount.updateMany({
        where: { customerId, isArchived: false, isDefault: true },
        data: { isDefault: false },
      });
      await tx.customerGstAccount.update({
        where: { id },
        data: { isDefault: true },
      });
    });

    const updated = await this.findOwned(customerId, id);
    await this.syncProfileDefault(customerId, updated);
    await this.invalidateProfileCache(customerId);
    return this.mapAccount(updated);
  }

  async archiveAccount(
    customerId: string,
    id: string,
  ): Promise<GstAccountResponseDto> {
    const row = await this.findOwned(customerId, id, { allowArchived: false });

    const updated = await this.prisma.$transaction(async (tx) => {
      const archived = await tx.customerGstAccount.update({
        where: { id },
        data: {
          isArchived: true,
          archivedAt: new Date(),
          isDefault: false,
        },
      });

      if (row.isDefault) {
        const next = await tx.customerGstAccount.findFirst({
          where: {
            customerId,
            isArchived: false,
            verificationStatus: GstVerificationStatus.VERIFIED,
          },
          orderBy: { createdAt: 'desc' },
        });
        if (next) {
          await tx.customerGstAccount.update({
            where: { id: next.id },
            data: { isDefault: true },
          });
          await this.syncProfileDefault(customerId, next, tx);
        } else {
          await this.clearProfileGst(customerId, tx);
        }
      }

      return archived;
    });

    await this.invalidateProfileCache(customerId);
    return this.mapAccount(updated);
  }

  /**
   * Validates a GST account for checkout/order placement and builds an
   * immutable billing snapshot. Returns null when GST invoice is not requested.
   */
  async resolveOrderGstSnapshot(
    customerId: string,
    opts: { gstInvoiceEnabled?: boolean; gstAccountId?: string | null },
  ): Promise<{
    gstInvoiceEnabled: boolean;
    gstAccountId: string | null;
    snapshot: OrderGstBillingSnapshot | null;
  }> {
    if (!opts.gstInvoiceEnabled) {
      return {
        gstInvoiceEnabled: false,
        gstAccountId: null,
        snapshot: null,
      };
    }

    if (!opts.gstAccountId) {
      throw new BadRequestException(
        'Select a GST account to issue a GST invoice',
      );
    }

    const account = await this.prisma.customerGstAccount.findFirst({
      where: {
        id: opts.gstAccountId,
        customerId,
        isArchived: false,
      },
    });

    if (!account) {
      throw new ForbiddenException(
        'GST account not found or does not belong to this customer',
      );
    }

    if (account.verificationStatus !== GstVerificationStatus.VERIFIED) {
      throw new BadRequestException(
        'Only a verified GST account can be used for invoicing',
      );
    }

    const snapshot: OrderGstBillingSnapshot = {
      gstAccountId: account.id,
      gstin: account.gstin,
      legalName: account.legalName,
      tradeName: account.tradeName,
      registeredAddress: account.registeredAddress,
      state: account.state,
      stateCode: account.stateCode,
      panNumber: account.panNumber,
      businessType: account.businessType,
      taxpayerType: account.taxpayerType,
      registrationStatus: account.registrationStatus,
      verificationStatus: account.verificationStatus,
      verifiedAt: account.verifiedAt?.toISOString() ?? null,
      verificationProvider: account.verificationProvider,
      providerReference: account.providerReference,
      invoiceEligible: true,
      snapshottedAt: new Date().toISOString(),
    };

    return {
      gstInvoiceEnabled: true,
      gstAccountId: account.id,
      snapshot,
    };
  }

  private async requireSession(
    customerId: string,
    token: string,
    expectedGstin: string,
  ): Promise<GstVerifySession> {
    const session = await this.cache.get<GstVerifySession>(
      this.sessionKey(token),
    );
    if (!session) {
      throw new BadRequestException(
        'Verification expired or invalid. Please verify the GSTIN again.',
      );
    }
    if (session.customerId !== customerId) {
      throw new ForbiddenException('Invalid verification session');
    }
    if (session.verification.gstin !== expectedGstin) {
      throw new BadRequestException(
        'Verification token does not match the submitted GSTIN',
      );
    }
    if (!session.verification.isActive) {
      throw new BadRequestException(
        'GSTIN is not active and cannot be saved',
      );
    }
    return session;
  }

  private sessionKey(token: string): string {
    return `gst:verify-session:${token}`;
  }

  private verificationToAccountData(v: NormalizedGstVerification) {
    return {
      gstin: v.gstin,
      legalName: v.legalName ?? v.tradeName ?? 'Verified GST Account',
      tradeName: v.tradeName,
      businessType: v.businessType,
      taxpayerType: v.taxpayerType,
      registrationStatus: v.registrationStatus,
      registrationDate: v.registrationDate,
      registeredAddress: v.registeredAddress,
      principalPlaceOfBusiness: v.principalPlaceOfBusiness,
      state: v.state,
      stateCode: v.stateCode,
      panNumber: v.panNumber,
      verificationStatus: GstVerificationStatus.VERIFIED,
      verifiedAt: new Date(v.verifiedAt),
      verificationProvider: v.verificationProvider,
      providerReference: v.providerReference,
    };
  }

  private async findOwned(
    customerId: string,
    id: string,
    opts?: { allowArchived?: boolean },
  ) {
    const row = await this.prisma.customerGstAccount.findFirst({
      where: {
        id,
        customerId,
        ...(opts?.allowArchived ? {} : { isArchived: false }),
      },
    });
    if (!row) {
      throw new NotFoundException('GST account not found');
    }
    return row;
  }

  private async syncProfileDefault(
    customerId: string,
    account: {
      gstin: string;
      legalName: string;
      tradeName: string | null;
      registeredAddress: string | null;
      state: string | null;
      panNumber: string | null;
      businessType: string | null;
      verifiedAt: Date | null;
    },
    db: DbClient = this.prisma,
  ) {
    await db.customerProfile.upsert({
      where: { customerId },
      create: {
        customerId,
        gstNumber: account.gstin,
        gstVerified: true,
        gstVerifiedAt: account.verifiedAt ?? new Date(),
        legalEntityName: account.legalName,
        companyName: account.tradeName ?? account.legalName,
        registeredAddress: account.registeredAddress,
        jurisdiction: account.state,
        panNumber: account.panNumber,
        businessType: account.businessType,
      },
      update: {
        gstNumber: account.gstin,
        gstVerified: true,
        gstVerifiedAt: account.verifiedAt ?? new Date(),
        legalEntityName: account.legalName,
        companyName: account.tradeName ?? account.legalName,
        registeredAddress: account.registeredAddress,
        jurisdiction: account.state,
        panNumber: account.panNumber,
        businessType: account.businessType,
      },
    });
  }

  private async clearProfileGst(
    customerId: string,
    db: DbClient = this.prisma,
  ) {
    await db.customerProfile.updateMany({
      where: { customerId },
      data: {
        gstNumber: null,
        gstVerified: false,
        gstVerifiedAt: null,
      },
    });
  }

  private async invalidateProfileCache(customerId: string) {
    await this.cache.del(`profile:${customerId}`);
  }

  private async writeAudit(
    customerId: string,
    gstin: string,
    success: boolean,
    error: unknown,
    verification?: NormalizedGstVerification,
  ) {
    try {
      let errorCode: string | null = null;
      let errorMessage: string | null = null;
      if (error instanceof SurepassGstError) {
        errorCode = error.code;
        errorMessage = error.message.slice(0, 500);
      } else if (error) {
        errorCode = 'UNKNOWN';
        errorMessage = String(error).slice(0, 500);
      }

      await this.prisma.gstVerificationAudit.create({
        data: {
          customerId,
          gstin,
          success,
          provider: 'surepass',
          providerReference: verification?.providerReference ?? null,
          registrationStatus: verification?.registrationStatus ?? null,
          errorCode,
          errorMessage,
        },
      });
    } catch (auditError) {
      this.logger.warn(`Failed to write GST audit: ${String(auditError)}`);
    }
  }

  private mapProviderError(error: unknown): Error {
    if (!(error instanceof SurepassGstError)) {
      this.logger.error(`Unexpected GST verify error: ${String(error)}`);
      return new ServiceUnavailableException(
        'GST verification is temporarily unavailable',
      );
    }

    switch (error.code) {
      case 'INVALID_GSTIN':
        return new BadRequestException(error.message);
      case 'PROVIDER_NOT_FOUND':
        return new BadRequestException(
          error.message || 'GSTIN could not be verified',
        );
      case 'INACTIVE_GSTIN':
        return new BadRequestException(error.message);
      case 'PROVIDER_RATE_LIMIT':
        return new ServiceUnavailableException(error.message);
      case 'PROVIDER_TIMEOUT':
      case 'PROVIDER_UNAVAILABLE':
      case 'NOT_CONFIGURED':
      case 'PROVIDER_AUTH':
      case 'UNEXPECTED_RESPONSE':
      default:
        return new ServiceUnavailableException(
          error.retryable
            ? error.message
            : 'GST verification failed. Please try again later.',
        );
    }
  }

  private mapAccount(row: {
    id: string;
    gstin: string;
    legalName: string;
    tradeName: string | null;
    businessType: string | null;
    taxpayerType: string | null;
    registrationStatus: string | null;
    registrationDate: string | null;
    registeredAddress: string | null;
    principalPlaceOfBusiness: string | null;
    state: string | null;
    stateCode: string | null;
    panNumber: string | null;
    verificationStatus: GstVerificationStatus;
    verifiedAt: Date | null;
    verificationProvider: string | null;
    providerReference: string | null;
    isDefault: boolean;
    isArchived: boolean;
    createdAt: Date;
    updatedAt: Date;
  }): GstAccountResponseDto {
    return {
      id: row.id,
      gstin: row.gstin,
      legalName: row.legalName,
      tradeName: row.tradeName,
      businessType: row.businessType,
      taxpayerType: row.taxpayerType,
      registrationStatus: row.registrationStatus,
      registrationDate: row.registrationDate,
      registeredAddress: row.registeredAddress,
      principalPlaceOfBusiness: row.principalPlaceOfBusiness,
      state: row.state,
      stateCode: row.stateCode,
      panNumber: row.panNumber,
      verificationStatus: row.verificationStatus,
      verifiedAt: row.verifiedAt?.toISOString() ?? null,
      verificationProvider: row.verificationProvider,
      providerReference: row.providerReference,
      isDefault: row.isDefault,
      isArchived: row.isArchived,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
