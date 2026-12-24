import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../common/database/prisma.service';

export type SellerProfile = {
  legalName: string;
  tradeName: string | null;
  gstin: string;
  pan: string | null;
  addressLine1: string;
  addressLine2: string;
  city: string;
  state: string;
  stateCode: string | null;
  pincode: string;
  phone: string;
  email: string;
  website: string;
  invoiceTerms: string;
  refundPolicyText: string;
};

export type GstConfigIssue = {
  field: string;
  message: string;
};

const DEFAULT_REASONS = [
  { code: 'ITEM_DAMAGED', label: 'Item damaged' },
  { code: 'WRONG_PRODUCT', label: 'Wrong product delivered' },
  { code: 'MISSING_QUANTITY', label: 'Missing quantity' },
  { code: 'QUALITY_ISSUE', label: 'Product quality issue' },
  { code: 'INCORRECT_SPEC', label: 'Incorrect item or specification' },
  { code: 'ORDER_CANCELLED', label: 'Order cancelled' },
  { code: 'DELIVERY_ISSUE', label: 'Delivery issue' },
  { code: 'OTHER', label: 'Other' },
];

const DEFAULT_POLICY_TEXT =
  'You may request a refund or replacement for damaged, defective, incorrect, or missing construction materials. Eligibility depends on delivery status, product category, and the configured return window. Non-returnable bulk or custom-cut materials may be excluded except where goods were damaged, defective, or not as ordered. Refunds are processed after review and, where required, inspection. Online payments are refunded to the original payment method through the payment provider. Cash-on-delivery refunds are paid only after finance verification.';

const DEFAULT_INVOICE_TERMS =
  '1. This invoice is issued for the supply of construction materials against the referenced order.\n2. Claims for damaged, short, or incorrect goods must be raised with supporting evidence within the published return window.\n3. Legitimate claims for damaged, defective, incorrect, or missing goods are not waived by a general no-return statement.\n4. Subject to applicable Indian tax and consumer-protection law.\n5. E.& O.E.';

@Injectable()
export class BusinessConfigService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {}

  async getSellerProfile(): Promise<SellerProfile> {
    const row = await this.prisma.businessProfile.findUnique({
      where: { id: 'default' },
    });
    const envName = this.configService.get<string>('company.name', 'Bajriwala');
    return {
      legalName: row?.legalName || envName,
      tradeName: row?.tradeName ?? null,
      gstin: (
        row?.gstin || this.configService.get<string>('company.gstin', '')
      ).trim(),
      pan: row?.pan ?? null,
      addressLine1:
        row?.addressLine1 ||
        this.configService.get<string>('company.addressLine1', ''),
      addressLine2:
        row?.addressLine2 ||
        this.configService.get<string>('company.addressLine2', ''),
      city: row?.city || this.configService.get<string>('company.city', ''),
      state: row?.state || this.configService.get<string>('company.state', ''),
      stateCode: row?.stateCode ?? null,
      pincode:
        row?.pincode || this.configService.get<string>('company.pincode', ''),
      phone: row?.phone || this.configService.get<string>('company.phone', ''),
      email: row?.email || this.configService.get<string>('company.email', ''),
      website:
        row?.website || this.configService.get<string>('company.website', ''),
      invoiceTerms:
        row?.invoiceTerms ||
        this.configService.get<string>(
          'invoice.termsAndConditions',
          DEFAULT_INVOICE_TERMS,
        ),
      refundPolicyText: row?.refundPolicyText || DEFAULT_POLICY_TEXT,
    };
  }

  gstConfigIssues(profile: SellerProfile): GstConfigIssue[] {
    const issues: GstConfigIssue[] = [];
    if (!profile.legalName.trim()) {
      issues.push({
        field: 'legalName',
        message: 'Registered legal business name is not configured.',
      });
    }
    if (!profile.gstin) {
      issues.push({
        field: 'gstin',
        message:
          'Seller GSTIN is not configured. A GST tax invoice cannot be issued.',
      });
    } else if (
      !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(profile.gstin)
    ) {
      issues.push({
        field: 'gstin',
        message: 'Configured GSTIN is not in the expected 15-character format.',
      });
    }
    if (
      !profile.addressLine1.trim() ||
      !profile.city.trim() ||
      !profile.state.trim() ||
      !profile.pincode.trim()
    ) {
      issues.push({
        field: 'address',
        message: 'Registered business address is incomplete.',
      });
    }
    return issues;
  }

  isGstCompliant(profile: SellerProfile): boolean {
    return this.gstConfigIssues(profile).length === 0;
  }

  async upsertSellerProfile(
    input: Partial<SellerProfile> & { updatedBy?: string },
  ) {
    const current = await this.getSellerProfile();
    return this.prisma.businessProfile.upsert({
      where: { id: 'default' },
      create: {
        id: 'default',
        legalName: input.legalName?.trim() || current.legalName,
        tradeName: input.tradeName ?? current.tradeName,
        gstin: input.gstin?.trim() || current.gstin || null,
        pan: input.pan ?? current.pan,
        addressLine1: input.addressLine1 ?? current.addressLine1,
        addressLine2: input.addressLine2 ?? current.addressLine2,
        city: input.city ?? current.city,
        state: input.state ?? current.state,
        stateCode: input.stateCode ?? current.stateCode,
        pincode: input.pincode ?? current.pincode,
        phone: input.phone ?? current.phone,
        email: input.email ?? current.email,
        website: input.website ?? current.website,
        invoiceTerms: input.invoiceTerms ?? current.invoiceTerms,
        refundPolicyText: input.refundPolicyText ?? current.refundPolicyText,
        updatedBy: input.updatedBy ?? null,
      },
      update: {
        ...(input.legalName != null
          ? { legalName: input.legalName.trim() }
          : {}),
        ...(input.tradeName !== undefined
          ? { tradeName: input.tradeName }
          : {}),
        ...(input.gstin !== undefined
          ? { gstin: input.gstin?.trim() || null }
          : {}),
        ...(input.pan !== undefined ? { pan: input.pan } : {}),
        ...(input.addressLine1 !== undefined
          ? { addressLine1: input.addressLine1 }
          : {}),
        ...(input.addressLine2 !== undefined
          ? { addressLine2: input.addressLine2 }
          : {}),
        ...(input.city !== undefined ? { city: input.city } : {}),
        ...(input.state !== undefined ? { state: input.state } : {}),
        ...(input.stateCode !== undefined
          ? { stateCode: input.stateCode }
          : {}),
        ...(input.pincode !== undefined ? { pincode: input.pincode } : {}),
        ...(input.phone !== undefined ? { phone: input.phone } : {}),
        ...(input.email !== undefined ? { email: input.email } : {}),
        ...(input.website !== undefined ? { website: input.website } : {}),
        ...(input.invoiceTerms !== undefined
          ? { invoiceTerms: input.invoiceTerms }
          : {}),
        ...(input.refundPolicyText !== undefined
          ? { refundPolicyText: input.refundPolicyText }
          : {}),
        updatedBy: input.updatedBy ?? null,
      },
    });
  }

  async getRefundPolicy() {
    const row = await this.prisma.refundPolicy.findUnique({
      where: { id: 'default' },
    });
    const seller = await this.getSellerProfile();
    return {
      requestWindowDays: row?.requestWindowDays ?? 7,
      allowBeforeDelivery: row?.allowBeforeDelivery ?? true,
      allowAfterDelivery: row?.allowAfterDelivery ?? true,
      requireEvidenceForDamage: row?.requireEvidenceForDamage ?? true,
      allowPartialRefunds: row?.allowPartialRefunds ?? true,
      allowReplacement: row?.allowReplacement ?? true,
      inspectionRequired: row?.inspectionRequired ?? true,
      eligibleCategoryIds: (row?.eligibleCategoryIds as string[] | null) ?? [],
      nonReturnableProductIds:
        (row?.nonReturnableProductIds as string[] | null) ?? [],
      eligibleReasons:
        (row?.eligibleReasons as Array<{
          code: string;
          label: string;
        }> | null) ?? DEFAULT_REASONS,
      policyText:
        row?.policyText || seller.refundPolicyText || DEFAULT_POLICY_TEXT,
    };
  }

  async upsertRefundPolicy(
    input: Record<string, unknown> & { updatedBy?: string },
  ) {
    const current = await this.getRefundPolicy();
    return this.prisma.refundPolicy.upsert({
      where: { id: 'default' },
      create: {
        id: 'default',
        requestWindowDays:
          typeof input.requestWindowDays === 'number'
            ? input.requestWindowDays
            : current.requestWindowDays,
        allowBeforeDelivery:
          typeof input.allowBeforeDelivery === 'boolean'
            ? input.allowBeforeDelivery
            : current.allowBeforeDelivery,
        allowAfterDelivery:
          typeof input.allowAfterDelivery === 'boolean'
            ? input.allowAfterDelivery
            : current.allowAfterDelivery,
        requireEvidenceForDamage:
          typeof input.requireEvidenceForDamage === 'boolean'
            ? input.requireEvidenceForDamage
            : current.requireEvidenceForDamage,
        allowPartialRefunds:
          typeof input.allowPartialRefunds === 'boolean'
            ? input.allowPartialRefunds
            : current.allowPartialRefunds,
        allowReplacement:
          typeof input.allowReplacement === 'boolean'
            ? input.allowReplacement
            : current.allowReplacement,
        inspectionRequired:
          typeof input.inspectionRequired === 'boolean'
            ? input.inspectionRequired
            : current.inspectionRequired,
        eligibleCategoryIds:
          input.eligibleCategoryIds ?? current.eligibleCategoryIds,
        nonReturnableProductIds:
          input.nonReturnableProductIds ?? current.nonReturnableProductIds,
        eligibleReasons: input.eligibleReasons ?? current.eligibleReasons,
        policyText:
          typeof input.policyText === 'string'
            ? input.policyText
            : current.policyText,
        updatedBy: input.updatedBy ?? null,
      },
      update: {
        ...(typeof input.requestWindowDays === 'number'
          ? { requestWindowDays: input.requestWindowDays }
          : {}),
        ...(typeof input.allowBeforeDelivery === 'boolean'
          ? { allowBeforeDelivery: input.allowBeforeDelivery }
          : {}),
        ...(typeof input.allowAfterDelivery === 'boolean'
          ? { allowAfterDelivery: input.allowAfterDelivery }
          : {}),
        ...(typeof input.requireEvidenceForDamage === 'boolean'
          ? { requireEvidenceForDamage: input.requireEvidenceForDamage }
          : {}),
        ...(typeof input.allowPartialRefunds === 'boolean'
          ? { allowPartialRefunds: input.allowPartialRefunds }
          : {}),
        ...(typeof input.allowReplacement === 'boolean'
          ? { allowReplacement: input.allowReplacement }
          : {}),
        ...(typeof input.inspectionRequired === 'boolean'
          ? { inspectionRequired: input.inspectionRequired }
          : {}),
        ...(input.eligibleCategoryIds
          ? { eligibleCategoryIds: input.eligibleCategoryIds }
          : {}),
        ...(input.nonReturnableProductIds
          ? { nonReturnableProductIds: input.nonReturnableProductIds }
          : {}),
        ...(input.eligibleReasons
          ? { eligibleReasons: input.eligibleReasons }
          : {}),
        ...(typeof input.policyText === 'string'
          ? { policyText: input.policyText }
          : {}),
        updatedBy: input.updatedBy ?? null,
      },
    });
  }
}
