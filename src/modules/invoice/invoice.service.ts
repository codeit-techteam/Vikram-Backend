import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  InvoiceStatus,
  PaymentStatus,
  Prisma,
} from '../../../generated/prisma/client';
import { EmailService } from '../../common/email/email.service';
import { buildPaginationMeta } from '../../common/dto/pagination.dto';
import { PrismaService } from '../../common/database/prisma.service';
import { isUuid } from '../../common/utils/record-id.util';
import { decimalToNumber } from '../orders/orders.constants';
import type { AdminInvoiceQueryDto } from './dto/invoice-query.dto';
import type { CustomerInvoiceQueryDto } from './dto/invoice-query.dto';
import type { RegenerateInvoiceDto } from './dto/invoice-list.dto';
import { InvoiceResponseDto } from './dto/invoice-response.dto';
import { InvoiceListItemDto } from './dto/invoice-list.dto';
import { InvoicePdfService } from './invoice-pdf.service';
import { InvoiceStorageService } from './invoice-storage.service';
import { BusinessConfigService } from '../business/business-config.service';
import { createInvoiceVerificationToken, parseInvoiceVerificationToken } from './invoice-verification.util';
import QRCode from 'qrcode';
import type {
  GstInvoiceData,
  InvoiceAddress,
  InvoiceFinancialSnapshot,
  InvoiceLineItem,
} from './types/invoice.types';
import {
  applyTaxBreakdownToItems,
  buildFinancialSnapshot,
  calculateTaxBreakdown,
  isInterStateSupply,
  parseFinancialSnapshot,
} from './utils/gst.util';

type OrderWithRelations = Prisma.OrderGetPayload<{
  include: {
    customer: { include: { profile: true } };
    address: true;
    items: true;
    invoice: true;
  };
}>;

type OrderForPdf = Prisma.OrderGetPayload<{
  include: {
    customer: { include: { profile: true } };
    address: true;
    items: true;
  };
}>;

type InvoiceRecord = {
  id: string;
  invoiceNumber: string;
  invoiceDate: Date;
  status: InvoiceStatus;
  subtotal: unknown;
  gstAmount: unknown;
  deliveryCharge: unknown;
  discountAmount: unknown;
  grandTotal: unknown;
  paymentMethod: InvoiceResponseDto['paymentMethod'];
  paymentStatus: InvoiceResponseDto['paymentStatus'];
  customerSnapshot: unknown;
  itemsSnapshot: unknown;
  addressSnapshot: unknown;
  financialSnapshot: unknown;
  pdfPath: string | null;
};

@Injectable()
export class InvoiceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly pdfService: InvoicePdfService,
    private readonly storageService: InvoiceStorageService,
    private readonly emailService: EmailService,
    private readonly businessConfig: BusinessConfigService,
  ) {}

  async getInvoice(
    customerId: string,
    orderId: string,
  ): Promise<InvoiceResponseDto> {
    const order = await this.findCustomerOrder(customerId, orderId);
    const invoice = await this.ensureInvoice(order);
    return this.toResponseDto(invoice, order);
  }

  async getInvoicePdf(
    customerId: string,
    orderId: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const order = await this.findCustomerOrder(customerId, orderId);
    const invoice = await this.ensureInvoice(order);
    return this.getOrGeneratePdf(invoice, order);
  }

  async listCustomerInvoices(
    customerId: string,
    query: CustomerInvoiceQueryDto,
  ) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;

    const where: Prisma.InvoiceWhereInput = {
      deletedAt: null,
      order: { customerId, deletedAt: null },
    };

    if (query.status) where.status = query.status;
    if (query.paymentStatus) {
      const normalized = query.paymentStatus.toUpperCase();
      if ((Object.values(PaymentStatus) as string[]).includes(normalized)) {
        where.paymentStatus = normalized as PaymentStatus;
      }
    }
    if (query.fromDate || query.toDate) {
      where.invoiceDate = {};
      if (query.fromDate) where.invoiceDate.gte = new Date(query.fromDate);
      if (query.toDate) where.invoiceDate.lte = new Date(query.toDate);
    }
    if (query.search) {
      where.OR = [
        { invoiceNumber: { contains: query.search, mode: 'insensitive' } },
        {
          order: {
            orderNumber: { contains: query.search, mode: 'insensitive' },
          },
        },
      ];
    }

    const sortBy = query.sortBy === 'grandTotal' ? 'grandTotal' : 'invoiceDate';
    const sortOrder = query.sortOrder ?? 'desc';

    const [invoices, total] = await Promise.all([
      this.prisma.invoice.findMany({
        where,
        orderBy: { [sortBy]: sortOrder },
        skip,
        take: limit,
        include: { order: { select: { orderNumber: true } } },
      }),
      this.prisma.invoice.count({ where }),
    ]);

    return {
      data: invoices.map((inv) => this.toListItem(inv)),
      meta: buildPaginationMeta(page, limit, total),
    };
  }

  async listAdminInvoices(query: AdminInvoiceQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;

    const where: Prisma.InvoiceWhereInput = { deletedAt: null };

    if (query.status) where.status = query.status;
    if (query.customerId) {
      where.order = { customerId: query.customerId, deletedAt: null };
    }
    if (query.fromDate || query.toDate) {
      where.invoiceDate = {};
      if (query.fromDate) where.invoiceDate.gte = new Date(query.fromDate);
      if (query.toDate) where.invoiceDate.lte = new Date(query.toDate);
    }
    if (query.search) {
      where.OR = [
        { invoiceNumber: { contains: query.search, mode: 'insensitive' } },
        {
          order: {
            orderNumber: { contains: query.search, mode: 'insensitive' },
          },
        },
        {
          order: {
            customer: {
              phone: { contains: query.search, mode: 'insensitive' },
            },
          },
        },
      ];
    }

    const [invoices, total] = await Promise.all([
      this.prisma.invoice.findMany({
        where,
        orderBy: { invoiceDate: query.sortOrder ?? 'desc' },
        skip,
        take: limit,
        include: {
          order: {
            select: {
              orderNumber: true,
              customer: {
                select: {
                  id: true,
                  fullName: true,
                  phone: true,
                  email: true,
                  profile: { select: { companyName: true, gstNumber: true } },
                },
              },
            },
          },
        },
      }),
      this.prisma.invoice.count({ where }),
    ]);

    return {
      data: invoices.map((inv) => ({
        ...this.toListItem(inv),
        customer: {
          id: inv.order.customer.id,
          fullName: inv.order.customer.fullName,
          phone: inv.order.customer.phone,
          email: inv.order.customer.email,
          companyName: inv.order.customer.profile?.companyName ?? null,
          gstNumber: inv.order.customer.profile?.gstNumber ?? null,
        },
      })),
      meta: buildPaginationMeta(page, limit, total),
    };
  }

  async getAdminInvoicePdf(
    invoiceId: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const invoice = await this.prisma.invoice.findFirst({
      where: {
        deletedAt: null,
        ...(isUuid(invoiceId)
          ? { id: invoiceId }
          : { invoiceNumber: invoiceId }),
      },
      include: {
        order: {
          include: {
            customer: { include: { profile: true } },
            address: true,
            items: { orderBy: { createdAt: 'asc' } },
          },
        },
      },
    });

    if (!invoice) {
      throw new NotFoundException('Invoice not found');
    }

    return this.getOrGeneratePdf(invoice, invoice.order);
  }

  /** Single invoice for an order — used by Customer, Hub, and Admin. */
  async getInvoiceByOrderId(orderId: string): Promise<InvoiceResponseDto> {
    const order = await this.findOrderForInvoice(orderId);
    const invoice = await this.ensureInvoice(order);
    return this.toResponseDto(invoice, order);
  }

  async getInvoicePdfByOrderId(
    orderId: string,
  ): Promise<{ buffer: Buffer; filename: string; invoiceId: string }> {
    const order = await this.findOrderForInvoice(orderId);
    const invoice = await this.ensureInvoice(order);
    const pdf = await this.getOrGeneratePdf(invoice, order);
    return { ...pdf, invoiceId: invoice.id };
  }

  private async findOrderForInvoice(
    orderId: string,
  ): Promise<OrderWithRelations> {
    const order = await this.prisma.order.findFirst({
      where: {
        deletedAt: null,
        ...(isUuid(orderId) ? { id: orderId } : { orderNumber: orderId }),
      },
      include: {
        customer: { include: { profile: true } },
        address: true,
        items: { orderBy: { createdAt: 'asc' } },
        invoice: true,
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    return order;
  }

  async regenerateInvoice(dto: RegenerateInvoiceDto, sendEmail = false) {
    if (!dto.invoiceId && !dto.orderId) {
      throw new BadRequestException('Either invoiceId or orderId is required');
    }

    const invoice = await this.prisma.invoice.findFirst({
      where: {
        deletedAt: null,
        ...(dto.invoiceId ? { id: dto.invoiceId } : { orderId: dto.orderId }),
      },
      include: {
        order: {
          include: {
            customer: { include: { profile: true } },
            address: true,
            items: { orderBy: { createdAt: 'asc' } },
          },
        },
      },
    });

    if (!invoice) {
      throw new NotFoundException('Invoice not found');
    }

    await this.storageService.deletePdf(invoice.pdfPath);

    const { buffer } = await this.generateAndPersistPdf(invoice, invoice.order);

    const updated = await this.prisma.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
    });

    let emailSent = false;
    const shouldSend =
      sendEmail ||
      dto.sendEmail ||
      this.configService.get<boolean>('invoice.emailEnabled', false);

    if (shouldSend) {
      const customerEmail =
        (invoice.customerSnapshot as { email?: string | null } | null)?.email ??
        invoice.order.customer.email;

      if (customerEmail) {
        const result = await this.emailService.sendInvoiceEmail({
          to: customerEmail,
          customerName:
            invoice.order.customer.fullName ??
            invoice.order.customer.profile?.companyName ??
            'Customer',
          invoiceNumber: invoice.invoiceNumber,
          orderNumber: invoice.order.orderNumber,
          pdfBuffer: buffer,
          pdfFilename: `${invoice.invoiceNumber}.pdf`,
        });
        emailSent = result.sent;
      }
    }

    return {
      id: updated.id,
      invoiceNumber: updated.invoiceNumber,
      pdfPath: updated.pdfPath!,
      pdfGeneratedAt: updated.pdfGeneratedAt!.toISOString(),
      emailSent,
    };
  }

  private async findCustomerOrder(
    customerId: string,
    orderId: string,
  ): Promise<OrderWithRelations> {
    const order = await this.prisma.order.findFirst({
      where: {
        customerId,
        deletedAt: null,
        ...(isUuid(orderId) ? { id: orderId } : { orderNumber: orderId }),
      },
      include: {
        customer: { include: { profile: true } },
        address: true,
        items: { orderBy: { createdAt: 'asc' } },
        invoice: true,
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    return order;
  }

  private async ensureInvoice(order: OrderWithRelations) {
    this.assertInvoiceEligible(order);
    if (order.invoice) {
      if (!order.invoice.verificationToken) {
        const token = createInvoiceVerificationToken(
          order.invoice.id,
          this.verificationSecret(),
        );
        return this.prisma.invoice.update({
          where: { id: order.invoice.id },
          data: { verificationToken: token, pdfPath: null },
        });
      }
      return order.invoice;
    }
    return this.generateInvoice(order);
  }

  private assertInvoiceEligible(order: {
    orderStatus: string;
    paymentMethod: string;
    paymentStatus: string;
  }) {
    if (
      order.paymentMethod === 'RAZORPAY' &&
      order.paymentStatus !== 'PAID' &&
      order.paymentStatus !== 'REFUNDED'
    ) {
      throw new BadRequestException(
        'Invoice is available after online payment is confirmed.',
      );
    }
  }

  private verificationSecret() {
    return (
      this.configService.get<string>('invoice.verificationSecret') ||
      this.configService.get<string>('jwt.secret') ||
      'dev-invoice-secret'
    );
  }

  async verifyPublicToken(token: string) {
    const parsed = parseInvoiceVerificationToken(
      token,
      this.verificationSecret(),
    );
    if (!parsed) {
      return { valid: false, reason: 'Invalid or tampered verification token.' };
    }
    const invoice = await this.prisma.invoice.findFirst({
      where: {
        id: parsed.invoiceId,
        verificationToken: token,
        deletedAt: null,
      },
      include: { order: { select: { orderNumber: true } } },
    });
    if (!invoice) {
      return { valid: false, reason: 'Invoice record was not found.' };
    }
    return {
      valid: invoice.status !== InvoiceStatus.CANCELLED,
      invoiceNumber: invoice.invoiceNumber,
      orderNumber: invoice.order.orderNumber,
      invoiceDate: invoice.invoiceDate.toISOString(),
      status: invoice.status,
      gstCompliant: invoice.gstCompliant,
      grandTotal: decimalToNumber(invoice.grandTotal),
    };
  }

  private async getOrGeneratePdf(
    invoice: InvoiceRecord,
    order: OrderForPdf,
  ): Promise<{ buffer: Buffer; filename: string }> {
    if (invoice.pdfPath) {
      const existing = await this.storageService.readPdf(invoice.pdfPath);
      if (existing) {
        return { buffer: existing, filename: `${invoice.invoiceNumber}.pdf` };
      }
    }

    return this.generateAndPersistPdf(invoice, order);
  }

  private async generateAndPersistPdf(
    invoice: InvoiceRecord,
    order: OrderForPdf,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const gstData = this.buildGstInvoiceData(invoice, order);
    if (gstData.verificationUrl) {
      gstData.qrPng = await QRCode.toBuffer(gstData.verificationUrl, {
        type: 'png',
        margin: 1,
        width: 180,
        errorCorrectionLevel: 'M',
      });
    }
    const buffer = await this.pdfService.generatePdf(gstData);
    const pdfPath = await this.storageService.savePdf(invoice.id, buffer);

    await this.prisma.invoice.update({
      where: { id: invoice.id },
      data: { pdfPath, pdfGeneratedAt: new Date() },
    });

    return { buffer, filename: `${invoice.invoiceNumber}.pdf` };
  }

  private buildGstInvoiceData(
    invoice: {
      id?: string;
      invoiceNumber: string;
      invoiceDate: Date;
      status: InvoiceStatus;
      subtotal: unknown;
      gstAmount: unknown;
      deliveryCharge: unknown;
      discountAmount: unknown;
      grandTotal: unknown;
      paymentMethod: string;
      paymentStatus: string;
      customerSnapshot: unknown;
      itemsSnapshot: unknown;
      addressSnapshot: unknown;
      financialSnapshot: unknown;
      verificationToken?: string | null;
      gstCompliant?: boolean;
      companySnapshot?: unknown;
    },
    order: OrderForPdf,
  ): GstInvoiceData {
    const companyState = this.configService.get<string>(
      'company.state',
      'Maharashtra',
    );
    const loyaltyPointValue = this.configService.get<number>(
      'invoice.loyaltyPointValue',
      0.01,
    );

    const customerSnapshot =
      (invoice.customerSnapshot as Record<string, unknown> | null) ?? {};
    const addressSnapshot = this.resolveAddress(invoice.addressSnapshot, order);
    const financial = parseFinancialSnapshot(
      invoice.financialSnapshot,
      buildFinancialSnapshot({
        loyaltyPointsUsed: order.loyaltyPointsUsed,
        membershipDiscount: order.membershipDiscount,
        discountAmount: order.discountAmount,
        bulkOrder: order.bulkOrder,
        loyaltyPointValue,
      }),
    );

    const rawItems =
      (invoice.itemsSnapshot as InvoiceLineItem[] | null) ??
      order.items.map((item) => ({
        name: item.name,
        quantity: item.quantity,
        unit: item.unit,
        unitPrice: decimalToNumber(item.unitPrice),
        gst: decimalToNumber(item.gst),
        subtotal: decimalToNumber(item.subtotal),
        sku: item.sku,
        hsnCode: item.hsnCode ?? null,
        discount: 0,
      }));

    const interState = isInterStateSupply(companyState, addressSnapshot.state);
    const items = applyTaxBreakdownToItems(rawItems, interState);
    const gstAmount = decimalToNumber(invoice.gstAmount);
    const taxBreakdown = calculateTaxBreakdown(gstAmount, interState);

    const seller = (invoice.companySnapshot as Record<string, string> | null) ?? null;
    const verifyBase =
      this.configService.get<string>('invoice.verifyBaseUrl') ||
      this.configService.get<string>('app.publicWebsiteUrl') ||
      '';
    const verificationUrl =
      invoice.verificationToken && verifyBase
        ? `${verifyBase.replace(/\/$/, '')}/verify/invoice/${invoice.verificationToken}`
        : null;

    return {
      company: {
        name:
          seller?.legalName ||
          this.configService.get<string>('company.name', 'Bajriwala'),
        gstin:
          seller?.gstin || this.configService.get<string>('company.gstin', ''),
        addressLine1:
          seller?.addressLine1 ||
          this.configService.get<string>('company.addressLine1', ''),
        addressLine2:
          seller?.addressLine2 ||
          this.configService.get<string>('company.addressLine2', ''),
        city: seller?.city || this.configService.get<string>('company.city', ''),
        state: seller?.state || companyState,
        pincode:
          seller?.pincode ||
          this.configService.get<string>('company.pincode', ''),
        phone:
          seller?.phone || this.configService.get<string>('company.phone', ''),
        email:
          seller?.email || this.configService.get<string>('company.email', ''),
        website:
          seller?.website ||
          this.configService.get<string>('company.website', ''),
      },
      invoiceNumber: invoice.invoiceNumber,
      invoiceDate: invoice.invoiceDate.toISOString(),
      orderNumber: order.orderNumber,
      status: invoice.status,
      customer: {
        fullName:
          (customerSnapshot.fullName as string | null | undefined) ??
          order.customer.fullName,
        phone: String(customerSnapshot.phone ?? order.customer.phone),
        email:
          (customerSnapshot.email as string | null | undefined) ??
          order.customer.email,
        companyName:
          (customerSnapshot.companyName as string | null | undefined) ??
          order.customer.profile?.companyName ??
          null,
        gstNumber:
          (customerSnapshot.gstNumber as string | null | undefined) ??
          order.customer.profile?.gstNumber ??
          null,
      },
      billingAddress: addressSnapshot,
      shippingAddress: addressSnapshot,
      items,
      subtotal: decimalToNumber(invoice.subtotal),
      discountAmount: decimalToNumber(invoice.discountAmount),
      deliveryCharge: decimalToNumber(invoice.deliveryCharge),
      loyaltyPointsUsed: financial.loyaltyPointsUsed,
      loyaltyRedeemedAmount: financial.loyaltyRedeemedAmount,
      membershipDiscount: financial.membershipDiscount,
      bulkDiscount: financial.bulkDiscount,
      gstAmount,
      taxBreakdown,
      grandTotal: decimalToNumber(invoice.grandTotal),
      paymentMethod: invoice.paymentMethod,
      paymentStatus: invoice.paymentStatus,
      termsAndConditions:
        seller?.invoiceTerms ||
        this.configService.get<string>('invoice.termsAndConditions', ''),
      gstCompliant: Boolean(invoice.gstCompliant),
      gstIssues: invoice.gstCompliant
        ? []
        : ['Seller GST configuration is incomplete. This document is not a GST tax invoice.'],
      verificationUrl,
      loadingCharges: decimalToNumber((order as { loadingCharges?: unknown }).loadingCharges ?? 0),
      unloadingCharges: decimalToNumber((order as { unloadingCharges?: unknown }).unloadingCharges ?? 0),
      placeOfSupply: addressSnapshot.state ?? null,
    };
  }

  private resolveAddress(
    addressSnapshot: unknown,
    order: OrderForPdf,
  ): InvoiceAddress {
    const snapshot = addressSnapshot as InvoiceAddress | null;
    if (snapshot?.line1) return snapshot;

    const delivery = order.deliveryAddress as InvoiceAddress | null;
    if (delivery?.line1) return delivery;

    return {
      id: order.address.id,
      label: order.address.label,
      line1: order.address.line1,
      line2: order.address.line2,
      city: order.address.city,
      state: order.address.state,
      pincode: order.address.pincode,
      country: order.address.country,
    };
  }

  private toResponseDto(
    invoice: {
      id: string;
      invoiceNumber: string;
      status: InvoiceStatus;
      invoiceDate: Date;
      subtotal: unknown;
      gstAmount: unknown;
      deliveryCharge: unknown;
      discountAmount: unknown;
      grandTotal: unknown;
      paymentMethod: InvoiceResponseDto['paymentMethod'];
      paymentStatus: InvoiceResponseDto['paymentStatus'];
      customerSnapshot: unknown;
      itemsSnapshot: unknown;
      addressSnapshot: unknown;
      financialSnapshot: unknown;
      pdfPath: string | null;
      pdfGeneratedAt: Date | null;
    },
    order: OrderWithRelations,
  ): InvoiceResponseDto {
    const gstData = this.buildGstInvoiceData(invoice, order);
    const customerSnapshot =
      (invoice.customerSnapshot as Record<string, unknown> | null) ?? null;

    return {
      id: invoice.id,
      orderId: order.id,
      orderNumber: order.orderNumber,
      invoiceNumber: invoice.invoiceNumber,
      status: invoice.status,
      invoiceDate: invoice.invoiceDate.toISOString(),
      customer: {
        id: String(customerSnapshot?.id ?? order.customer.id),
        fullName: gstData.customer.fullName,
        phone: gstData.customer.phone,
        email: gstData.customer.email,
        companyName: gstData.customer.companyName,
        gstNumber: gstData.customer.gstNumber,
      },
      items: gstData.items,
      gst: gstData.gstAmount,
      subtotal: gstData.subtotal,
      deliveryCharge: gstData.deliveryCharge,
      discountAmount: gstData.discountAmount,
      grandTotal: gstData.grandTotal,
      paymentMethod: invoice.paymentMethod,
      paymentStatus: invoice.paymentStatus,
      address: gstData.billingAddress as Record<string, unknown>,
      financial: {
        loyaltyPointsUsed: gstData.loyaltyPointsUsed,
        loyaltyRedeemedAmount: gstData.loyaltyRedeemedAmount,
        membershipDiscount: gstData.membershipDiscount,
        bulkDiscount: gstData.bulkDiscount,
        bulkOrder: parseFinancialSnapshot(invoice.financialSnapshot).bulkOrder,
      },
      taxBreakdown: gstData.taxBreakdown,
      pdfPath: invoice.pdfPath,
      pdfGeneratedAt: invoice.pdfGeneratedAt?.toISOString() ?? null,
    };
  }

  private toListItem(invoice: {
    id: string;
    orderId: string;
    invoiceNumber: string;
    status: InvoiceStatus;
    invoiceDate: Date;
    grandTotal: unknown;
    paymentStatus: string;
    pdfPath: string | null;
    pdfGeneratedAt: Date | null;
    customerSnapshot?: unknown;
    itemsSnapshot?: unknown;
    order: { orderNumber: string };
  }): InvoiceListItemDto {
    const customerSnapshot =
      (invoice.customerSnapshot as Record<string, unknown> | null) ?? {};
    const gstNumber = String(customerSnapshot.gstNumber ?? '').trim();
    const customerName =
      String(
        customerSnapshot.companyName ?? customerSnapshot.fullName ?? '',
      ).trim() || null;
    const items = Array.isArray(invoice.itemsSnapshot)
      ? (invoice.itemsSnapshot as Array<{ name?: string }>)
      : [];
    const productNames = items
      .map((item) => String(item?.name ?? '').trim())
      .filter(Boolean);

    return {
      id: invoice.id,
      orderId: invoice.orderId,
      orderNumber: invoice.order.orderNumber,
      invoiceNumber: invoice.invoiceNumber,
      status: invoice.status,
      invoiceDate: invoice.invoiceDate.toISOString(),
      grandTotal: decimalToNumber(invoice.grandTotal),
      paymentStatus: invoice.paymentStatus,
      customerName,
      invoiceType: gstNumber ? 'GST' : 'RETAIL',
      productNames,
      pdfPath: invoice.pdfPath,
      pdfGeneratedAt: invoice.pdfGeneratedAt?.toISOString() ?? null,
    };
  }

  private buildCustomerSnapshot(order: OrderWithRelations) {
    const billing = order.gstBillingSnapshot as
      | {
          gstin?: string;
          legalName?: string;
          tradeName?: string | null;
          registeredAddress?: string | null;
          state?: string | null;
          stateCode?: string | null;
          verificationStatus?: string;
        }
      | null;

    if (order.gstInvoiceEnabled && billing?.gstin) {
      return {
        id: order.customer.id,
        fullName: order.customer.fullName,
        phone: order.customer.phone,
        email: order.customer.email,
        companyName: billing.legalName ?? billing.tradeName ?? null,
        gstNumber: billing.gstin,
        gstInvoiceEnabled: true,
        gstLegalName: billing.legalName ?? null,
        gstTradeName: billing.tradeName ?? null,
        gstRegisteredAddress: billing.registeredAddress ?? null,
        gstState: billing.state ?? null,
        gstStateCode: billing.stateCode ?? null,
        gstVerificationStatus: billing.verificationStatus ?? null,
      };
    }

    return {
      id: order.customer.id,
      fullName: order.customer.fullName,
      phone: order.customer.phone,
      email: order.customer.email,
      companyName: order.customer.profile?.companyName ?? null,
      gstNumber: order.customer.profile?.gstNumber ?? null,
      gstInvoiceEnabled: false,
    };
  }

  private async generateInvoice(order: OrderWithRelations) {
    this.assertInvoiceEligible(order);
    const year = new Date().getFullYear();
    const seq = await this.nextInvoiceSequence(year);
    const invoiceNumber = `INV-${year}-${String(seq).padStart(6, '0')}`;
    const loyaltyPointValue = this.configService.get<number>(
      'invoice.loyaltyPointValue',
      0.01,
    );
    const seller = await this.businessConfig.getSellerProfile();
    const gstCompliant = this.businessConfig.isGstCompliant(seller);
    const created = await this.prisma.invoice.create({
      data: {
        orderId: order.id,
        invoiceNumber,
        status:
          order.orderStatus === 'CANCELLED'
            ? InvoiceStatus.CANCELLED
            : InvoiceStatus.GENERATED,
        invoiceDate: new Date(),
        subtotal: decimalToNumber(order.subtotal),
        gstAmount: decimalToNumber(order.gstAmount),
        deliveryCharge: decimalToNumber(order.deliveryCharge),
        discountAmount: decimalToNumber(order.discountAmount),
        grandTotal: decimalToNumber(order.grandTotal),
        paymentMethod: order.paymentMethod,
        paymentStatus: order.paymentStatus,
        gstCompliant,
        companySnapshot: seller as unknown as Prisma.InputJsonValue,
        customerSnapshot: this.buildCustomerSnapshot(order),
        itemsSnapshot: order.items.map((item) => ({
          name: item.name,
          sku: item.sku,
          hsnCode: item.hsnCode ?? null,
          quantity: item.quantity,
          unit: item.unit,
          unitPrice: decimalToNumber(item.unitPrice),
          gst: decimalToNumber(item.gst),
          subtotal: decimalToNumber(item.subtotal),
          discount: 0,
        })),
        addressSnapshot: (order.deliveryAddress as object | null) ?? {
          id: order.address.id,
          label: order.address.label,
          line1: order.address.line1,
          line2: order.address.line2,
          city: order.address.city,
          state: order.address.state,
          pincode: order.address.pincode,
          country: order.address.country,
        },
        financialSnapshot: buildFinancialSnapshot({
          loyaltyPointsUsed: order.loyaltyPointsUsed,
          membershipDiscount: order.membershipDiscount,
          discountAmount: order.discountAmount,
          bulkOrder: order.bulkOrder,
          loyaltyPointValue,
        }) as unknown as Prisma.InputJsonValue,
      },
    });
    const token = createInvoiceVerificationToken(
      created.id,
      this.verificationSecret(),
    );
    return this.prisma.invoice.update({
      where: { id: created.id },
      data: { verificationToken: token },
    });
  }

  private async nextInvoiceSequence(year: number): Promise<number> {
    const seq = await this.prisma.invoiceNumberSequence.upsert({
      where: { year },
      create: { year, lastValue: 1 },
      update: { lastValue: { increment: 1 } },
    });
    return seq.lastValue;
  }
}
