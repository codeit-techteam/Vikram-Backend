import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  forwardRef,
} from '@nestjs/common';
import {
  NotificationType,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  RefundPreferredResolution,
  RefundRequestStatus,
} from '../../../generated/prisma/client';
import { PrismaService } from '../../common/database/prisma.service';
import { parseOptionalEnumFilter } from '../../common/utils/prisma-enum-filter';
import { decimalToNumber, toMoney } from '../../common/shopping/pricing.util';
import { rupeesToPaise } from '../payments/razorpay.crypto';
import { PaymentsService } from '../payments/payments.service';
import { NotificationService } from '../notification/notification.service';
import { BusinessConfigService } from '../business/business-config.service';
import { OrderInventoryService } from '../inventory/order-inventory.service';
import { CANCELLABLE_STATUSES } from '../orders/orders.constants';
import {
  ALLOWED_REFUND_TRANSITIONS,
  EVIDENCE_REASONS,
  OPEN_REFUND_STATUSES,
} from './refunds.constants';
import type { CustomerRefundInfoDto } from './dto/refunds.dto';
import type {
  AdminRefundActionDto,
  AdminRefundQueryDto,
  CreateRefundRequestDto,
} from './dto/refunds.dto';

const DELIVERED_STATUSES: OrderStatus[] = [OrderStatus.DELIVERED];
const PRE_DISPATCH: OrderStatus[] = [
  OrderStatus.PENDING,
  OrderStatus.CONFIRMED,
  OrderStatus.HUB_ASSIGNED,
  OrderStatus.AWAITING_HUB_ALLOCATION,
];

@Injectable()
export class RefundsService {
  private readonly logger = new Logger(RefundsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(forwardRef(() => PaymentsService))
    private readonly paymentsService: PaymentsService,
    private readonly notificationService: NotificationService,
    private readonly businessConfig: BusinessConfigService,
    private readonly inventory: OrderInventoryService,
  ) {}

  async getPolicyForCustomer() {
    return this.businessConfig.getRefundPolicy();
  }

  async getEligibility(customerId: string, orderId: string) {
    const order = await this.loadCustomerOrder(customerId, orderId);
    const policy = await this.businessConfig.getRefundPolicy();
    const claimed = await this.claimedQuantities(orderId);
    const delivered = DELIVERED_STATUSES.includes(order.orderStatus);
    const beforeDelivery =
      !delivered && order.orderStatus !== OrderStatus.CANCELLED;
    const windowOk = this.withinWindow(order, policy.requestWindowDays);
    const canCancel = CANCELLABLE_STATUSES.includes(order.orderStatus);
    const canRequestRefund =
      order.orderStatus !== OrderStatus.CANCELLED &&
      windowOk &&
      ((beforeDelivery && policy.allowBeforeDelivery) ||
        (delivered && policy.allowAfterDelivery));

    return {
      canCancel,
      canRequestRefund,
      canReportIssue: canRequestRefund,
      policyText: policy.policyText,
      reasons: policy.eligibleReasons,
      requestWindowDays: policy.requestWindowDays,
      items: order.items.map((item) => {
        const used = claimed.get(item.id) ?? 0;
        return {
          orderItemId: item.id,
          name: item.name,
          sku: item.sku,
          quantity: item.quantity,
          claimedQuantity: used,
          remainingQuantity: Math.max(0, item.quantity - used),
          unitPrice: decimalToNumber(item.unitPrice),
          gst: decimalToNumber(item.gst),
        };
      }),
    };
  }

  async createCustomerRequest(
    customerId: string,
    orderId: string,
    dto: CreateRefundRequestDto,
    idempotencyKey?: string | null,
  ) {
    if (idempotencyKey) {
      const existing = await this.prisma.refundRequest.findUnique({
        where: { idempotencyKey },
        include: this.detailInclude(),
      });
      if (existing) return this.toCustomerDto(existing);
    }

    const order = await this.loadCustomerOrder(customerId, orderId);
    const eligibility = await this.getEligibility(customerId, orderId);
    if (!eligibility.canRequestRefund) {
      throw new BadRequestException(
        'This order is not eligible for a refund or return request.',
      );
    }

    const policy = await this.businessConfig.getRefundPolicy();
    const reason = policy.eligibleReasons.find(
      (r) => r.code === dto.reasonCode,
    );
    if (!reason) {
      throw new BadRequestException('Selected refund reason is not allowed.');
    }
    if (
      policy.requireEvidenceForDamage &&
      EVIDENCE_REASONS.has(dto.reasonCode) &&
      !(dto.evidenceUrls && dto.evidenceUrls.length > 0)
    ) {
      throw new BadRequestException(
        'Photo or video evidence is required for this reason.',
      );
    }

    const claimed = await this.claimedQuantities(orderId);
    const requestItems: Array<{
      orderItemId: string;
      productId: string;
      variantId: string | null;
      quantity: number;
      unitPrice: number;
      gstPercent: number;
      requestedAmount: number;
    }> = [];

    for (const line of dto.items) {
      const item = order.items.find((row) => row.id === line.orderItemId);
      if (!item) throw new BadRequestException('Order item not found.');
      if (
        policy.nonReturnableProductIds.includes(item.productId) &&
        !EVIDENCE_REASONS.has(dto.reasonCode)
      ) {
        throw new BadRequestException(
          `"${item.name}" is not returnable except for damage, defect, missing, or incorrect supply.`,
        );
      }
      const remaining = item.quantity - (claimed.get(item.id) ?? 0);
      if (line.quantity > remaining) {
        throw new BadRequestException(
          `Only ${remaining} unit(s) of "${item.name}" remain eligible.`,
        );
      }
      if (!policy.allowPartialRefunds && line.quantity !== remaining) {
        throw new BadRequestException('Partial refunds are not enabled.');
      }
      const unit = decimalToNumber(item.unitPrice);
      const gst = decimalToNumber(item.gst);
      const taxable = toMoney(unit * line.quantity);
      const tax = toMoney((taxable * gst) / 100);
      requestItems.push({
        orderItemId: item.id,
        productId: item.productId,
        variantId: item.variantId,
        quantity: line.quantity,
        unitPrice: unit,
        gstPercent: gst,
        requestedAmount: toMoney(taxable + tax),
      });
    }

    const requestedAmount = toMoney(
      requestItems.reduce((sum, row) => sum + row.requestedAmount, 0),
    );
    const maxEligible = decimalToNumber(order.grandTotal);
    if (requestedAmount > maxEligible + 0.009) {
      throw new BadRequestException(
        'Requested amount exceeds the order total.',
      );
    }

    const payment = await this.prisma.payment.findFirst({
      where: {
        orderId,
        status: { in: ['CAPTURED', 'AUTHORIZED', 'REFUNDED'] },
      },
      orderBy: { createdAt: 'desc' },
    });

    const requestNumber = await this.nextRequestNumber();
    const created = await this.prisma.refundRequest.create({
      data: {
        requestNumber,
        customerId,
        orderId,
        paymentId: payment?.id ?? null,
        reasonCode: dto.reasonCode,
        description: dto.description?.trim() || null,
        preferredResolution:
          (dto.preferredResolution as RefundPreferredResolution) ??
          RefundPreferredResolution.REFUND,
        requestedAmount,
        idempotencyKey: idempotencyKey?.slice(0, 120) || null,
        refundDestination: dto.refundDestination
          ? (dto.refundDestination as Prisma.InputJsonValue)
          : undefined,
        items: { create: requestItems },
        events: {
          create: {
            status: RefundRequestStatus.REQUESTED,
            actor: 'CUSTOMER',
            actorRole: 'CUSTOMER',
            remarks: dto.description?.trim() || reason.label,
            customerVisible: true,
          },
        },
        evidence: dto.evidenceUrls?.length
          ? {
              create: dto.evidenceUrls.slice(0, 8).map((url) => ({
                fileUrl: url.slice(0, 2000),
              })),
            }
          : undefined,
      },
      include: this.detailInclude(),
    });

    await this.notify(
      customerId,
      'Refund request submitted',
      `Request ${created.requestNumber} for order ${order.orderNumber} is under review.`,
      created.id,
    );

    return this.toCustomerDto(created);
  }

  async listCustomerRequests(customerId: string) {
    const rows = await this.prisma.refundRequest.findMany({
      where: { customerId },
      orderBy: { createdAt: 'desc' },
      include: this.detailInclude(),
      take: 50,
    });
    return rows.map((row) => this.toCustomerDto(row));
  }

  async getCustomerRequest(customerId: string, id: string) {
    const row = await this.prisma.refundRequest.findFirst({
      where: { id, customerId },
      include: this.detailInclude(),
    });
    if (!row) throw new NotFoundException('Refund request not found');
    return this.toCustomerDto(row);
  }

  async submitAdditionalInfo(
    customerId: string,
    id: string,
    dto: CustomerRefundInfoDto,
  ) {
    const row = await this.prisma.refundRequest.findFirst({
      where: { id, customerId },
    });
    if (!row) throw new NotFoundException('Refund request not found');
    if (row.status !== RefundRequestStatus.INFO_REQUIRED) {
      throw new BadRequestException(
        'Additional information is not requested for this refund.',
      );
    }
    if (dto.evidenceUrls?.length) {
      await this.prisma.refundEvidence.createMany({
        data: dto.evidenceUrls.slice(0, 8).map((url) => ({
          refundRequestId: id,
          fileUrl: url.slice(0, 2000),
        })),
      });
    }
    if (dto.refundDestination) {
      await this.prisma.refundRequest.update({
        where: { id },
        data: {
          refundDestination: dto.refundDestination ?? Prisma.JsonNull,
        },
      });
    }
    await this.prisma.refundRequest.update({
      where: { id },
      data: {
        status: RefundRequestStatus.UNDER_REVIEW,
        description: dto.description?.trim()
          ? `${row.description ?? ''}\n${dto.description.trim()}`.trim()
          : row.description,
      },
    });
    await this.addEvent(
      id,
      RefundRequestStatus.UNDER_REVIEW,
      'CUSTOMER',
      'CUSTOMER',
      dto.description?.trim() || 'Customer submitted additional information.',
    );
    return this.getCustomerRequest(customerId, id);
  }

  async saveRefundDestination(
    customerId: string,
    id: string,
    destination: CustomerRefundInfoDto['refundDestination'],
  ) {
    const row = await this.prisma.refundRequest.findFirst({
      where: { id, customerId },
      include: { order: { select: { paymentMethod: true } } },
    });
    if (!row) throw new NotFoundException('Refund request not found');
    if (row.order.paymentMethod === PaymentMethod.RAZORPAY) {
      throw new BadRequestException(
        'Online payments are refunded to the original payment method.',
      );
    }
    if (
      !destination?.upiId &&
      !(destination?.accountNumber && destination.ifsc)
    ) {
      throw new BadRequestException(
        'Provide a UPI ID or bank account number and IFSC.',
      );
    }
    await this.prisma.refundRequest.update({
      where: { id },
      data: { refundDestination: destination ?? Prisma.JsonNull },
    });
    await this.addEvent(
      id,
      row.status,
      'CUSTOMER',
      'CUSTOMER',
      'Customer submitted refund destination details.',
    );
    return this.getCustomerRequest(customerId, id);
  }

  async createFromPaidCancellation(orderId: string, reason: string) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, deletedAt: null },
      include: {
        items: true,
        payments: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
    });
    if (!order) return null;
    const paid =
      order.paymentStatus === PaymentStatus.PAID ||
      order.paymentStatus === PaymentStatus.COLLECTED;
    if (!paid) return null;

    const existing = await this.prisma.refundRequest.findFirst({
      where: {
        orderId,
        reasonCode: 'ORDER_CANCELLED',
        status: {
          notIn: [RefundRequestStatus.REJECTED, RefundRequestStatus.CANCELLED],
        },
      },
    });
    if (existing) return existing;

    const requestNumber = await this.nextRequestNumber();
    const created = await this.prisma.refundRequest.create({
      data: {
        requestNumber,
        customerId: order.customerId,
        orderId,
        paymentId: order.payments[0]?.id ?? null,
        reasonCode: 'ORDER_CANCELLED',
        description: reason,
        requestedAmount: order.grandTotal,
        status: RefundRequestStatus.APPROVED,
        approvedAmount: order.grandTotal,
        items: {
          create: order.items.map((item) => ({
            orderItemId: item.id,
            productId: item.productId,
            variantId: item.variantId,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            gstPercent: item.gst,
            requestedAmount: toMoney(
              decimalToNumber(item.subtotal) *
                (1 + decimalToNumber(item.gst) / 100),
            ),
          })),
        },
        events: {
          create: [
            {
              status: RefundRequestStatus.REQUESTED,
              actor: 'SYSTEM',
              actorRole: 'SYSTEM',
              remarks: reason,
            },
            {
              status: RefundRequestStatus.APPROVED,
              actor: 'SYSTEM',
              actorRole: 'SYSTEM',
              remarks:
                'Paid order cancelled before dispatch. Refund pending provider confirmation.',
            },
          ],
        },
      },
    });

    try {
      await this.initiateMoneyRefund(created.id, 'SYSTEM');
    } catch (error) {
      this.logger.warn(
        `Refund initiation after cancel failed for ${order.orderNumber}: ${
          error instanceof Error ? error.message : 'unknown'
        }`,
      );
    }
    return created;
  }

  async adminDashboard() {
    const [grouped, refunded] = await Promise.all([
      this.prisma.refundRequest.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
      this.prisma.refundRequest.aggregate({
        where: {
          status: {
            in: [
              RefundRequestStatus.REFUNDED,
              RefundRequestStatus.PARTIALLY_REFUNDED,
            ],
          },
        },
        _sum: { approvedAmount: true },
        _count: { _all: true },
      }),
    ]);
    const count = (status: RefundRequestStatus) =>
      grouped.find((row) => row.status === status)?._count._all ?? 0;
    return {
      total: grouped.reduce((sum, row) => sum + row._count._all, 0),
      pendingReview:
        count(RefundRequestStatus.REQUESTED) +
        count(RefundRequestStatus.UNDER_REVIEW),
      underInvestigation:
        count(RefundRequestStatus.INFO_REQUIRED) +
        count(RefundRequestStatus.ESCALATED),
      approved: count(RefundRequestStatus.APPROVED),
      rejected: count(RefundRequestStatus.REJECTED),
      awaitingPickup:
        count(RefundRequestStatus.RETURN_REQUIRED) +
        count(RefundRequestStatus.PICKUP_SCHEDULED),
      awaitingInspection: count(RefundRequestStatus.RECEIVED),
      refundProcessing:
        count(RefundRequestStatus.REFUND_INITIATED) +
        count(RefundRequestStatus.REFUND_PROCESSING),
      completed: refunded._count._all,
      totalRefundedAmount: decimalToNumber(refunded._sum.approvedAmount ?? 0),
    };
  }

  async adminList(query: AdminRefundQueryDto) {
    const page = query.page && query.page > 0 ? query.page : 1;
    const limit =
      query.limit && query.limit > 0 ? Math.min(query.limit, 100) : 20;
    const where: Prisma.RefundRequestWhereInput = {};
    if (query.status) {
      where.status = parseOptionalEnumFilter(
        query.status,
        RefundRequestStatus,
      );
    }
    if (query.fromDate || query.toDate) {
      where.createdAt = {
        ...(query.fromDate ? { gte: new Date(query.fromDate) } : {}),
        ...(query.toDate
          ? { lte: new Date(`${query.toDate}T23:59:59.999Z`) }
          : {}),
      };
    }
    if (query.search?.trim()) {
      const search = query.search.trim();
      where.OR = [
        { requestNumber: { contains: search, mode: 'insensitive' } },
        { order: { orderNumber: { contains: search, mode: 'insensitive' } } },
        { customer: { fullName: { contains: search, mode: 'insensitive' } } },
        { customer: { phone: { contains: search } } },
      ];
    }
    const [rows, total] = await Promise.all([
      this.prisma.refundRequest.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          customer: { select: { id: true, fullName: true, phone: true } },
          order: { select: { id: true, orderNumber: true, grandTotal: true } },
          items: true,
        },
      }),
      this.prisma.refundRequest.count({ where }),
    ]);
    return {
      data: rows.map((row) => ({
        id: row.id,
        requestNumber: row.requestNumber,
        orderId: row.orderId,
        orderNumber: row.order.orderNumber,
        customerName: row.customer.fullName,
        customerPhone: row.customer.phone,
        items: row.items,
        requestedAmount: decimalToNumber(row.requestedAmount),
        approvedAmount:
          row.approvedAmount != null
            ? decimalToNumber(row.approvedAmount)
            : null,
        reasonCode: row.reasonCode,
        status: row.status,
        assignedAdminId: row.assignedAdminId,
        priority: row.priority,
        createdAt: row.createdAt.toISOString(),
      })),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  async adminDetail(id: string) {
    const row = await this.prisma.refundRequest.findUnique({
      where: { id },
      include: {
        ...this.detailInclude(),
        customer: {
          select: { id: true, fullName: true, phone: true, email: true },
        },
        order: {
          include: {
            items: true,
            timeline: { orderBy: { createdAt: 'asc' } },
            invoice: true,
            payments: { orderBy: { createdAt: 'desc' } },
          },
        },
        payment: true,
        refund: true,
      },
    });
    if (!row) throw new NotFoundException('Refund request not found');

    const previous = await this.prisma.refundRequest.findMany({
      where: {
        OR: [{ orderId: row.orderId }, { customerId: row.customerId }],
        id: { not: row.id },
      },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: {
        id: true,
        requestNumber: true,
        status: true,
        requestedAmount: true,
        createdAt: true,
      },
    });

    const stock = row.order.hubId
      ? await this.prisma.hubInventory.findMany({
          where: {
            hubId: row.order.hubId,
            productId: { in: row.items.map((item) => item.productId) },
          },
        })
      : [];

    return {
      ...this.toCustomerDto(row, true),
      customer: row.customer,
      order: {
        id: row.order.id,
        orderNumber: row.order.orderNumber,
        orderStatus: row.order.orderStatus,
        paymentMethod: row.order.paymentMethod,
        paymentStatus: row.order.paymentStatus,
        grandTotal: decimalToNumber(row.order.grandTotal),
        items: row.order.items,
        timeline: row.order.timeline,
        invoice: row.order.invoice,
      },
      payment: row.payment,
      refund: row.refund,
      previousClaims: previous,
      inventory: stock,
      internalNotes: row.internalNotes,
      maxEligibleAmount: decimalToNumber(row.order.grandTotal),
    };
  }

  async adminAct(
    id: string,
    action: string,
    dto: AdminRefundActionDto,
    actor: { id: string; name: string; role: string },
  ) {
    const row = await this.prisma.refundRequest.findUnique({
      where: { id },
      include: { items: true, order: true, payment: true },
    });
    if (!row) throw new NotFoundException('Refund request not found');

    switch (action) {
      case 'review':
        return this.transition(
          row.id,
          RefundRequestStatus.UNDER_REVIEW,
          actor,
          dto,
        );
      case 'request-info':
        if (!dto.customerVisibleRemarks?.trim()) {
          throw new BadRequestException(
            'Customer-visible remarks are required.',
          );
        }
        return this.transition(
          row.id,
          RefundRequestStatus.INFO_REQUIRED,
          actor,
          dto,
        );
      case 'approve':
        return this.approve(row, dto, actor);
      case 'reject':
        if (!dto.reason?.trim()) {
          throw new BadRequestException('A rejection reason is required.');
        }
        await this.prisma.refundRequest.update({
          where: { id },
          data: { rejectReason: dto.reason.trim().slice(0, 500) },
        });
        return this.transition(row.id, RefundRequestStatus.REJECTED, actor, {
          ...dto,
          customerVisibleRemarks: dto.reason,
        });
      case 'require-return':
        return this.transition(
          row.id,
          RefundRequestStatus.RETURN_REQUIRED,
          actor,
          dto,
        );
      case 'schedule-pickup':
        await this.prisma.refundRequest.update({
          where: { id },
          data: {
            pickupScheduledAt: dto.pickupScheduledAt
              ? new Date(dto.pickupScheduledAt)
              : new Date(),
          },
        });
        return this.transition(
          row.id,
          RefundRequestStatus.PICKUP_SCHEDULED,
          actor,
          dto,
        );
      case 'mark-received':
        await this.prisma.refundRequest.update({
          where: { id },
          data: { receivedAt: new Date() },
        });
        return this.transition(
          row.id,
          RefundRequestStatus.RECEIVED,
          actor,
          dto,
        );
      case 'inspect':
        return this.inspect(row, dto, actor);
      case 'initiate-refund':
        return this.initiateMoneyRefund(id, actor.name);
      case 'mark-manual-paid':
        return this.markManualPaid(row, dto, actor);
      case 'replacement':
        return this.transition(
          row.id,
          RefundRequestStatus.REPLACEMENT_APPROVED,
          actor,
          dto,
        );
      case 'escalate':
        return this.transition(
          row.id,
          RefundRequestStatus.ESCALATED,
          actor,
          dto,
        );
      case 'assign':
        await this.prisma.refundRequest.update({
          where: { id },
          data: { assignedAdminId: dto.assignedAdminId ?? actor.id },
        });
        return this.adminDetail(id);
      default:
        throw new BadRequestException(`Unknown refund action: ${action}`);
    }
  }

  async syncProviderRefund(input: {
    providerRefundId?: string | null;
    providerPaymentId?: string | null;
    status: string;
  }) {
    const request = await this.prisma.refundRequest.findFirst({
      where: {
        OR: [
          ...(input.providerRefundId
            ? [{ providerRefundId: input.providerRefundId }]
            : []),
          ...(input.providerPaymentId
            ? [{ payment: { providerPaymentId: input.providerPaymentId } }]
            : []),
        ],
        status: {
          in: [
            RefundRequestStatus.REFUND_INITIATED,
            RefundRequestStatus.REFUND_PROCESSING,
            RefundRequestStatus.APPROVED,
          ],
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (!request) return;

    if (input.status === 'processed') {
      const partial =
        request.approvedAmount != null &&
        decimalToNumber(request.approvedAmount) + 0.009 <
          decimalToNumber(request.requestedAmount);
      await this.prisma.refundRequest.update({
        where: { id: request.id },
        data: {
          status: partial
            ? RefundRequestStatus.PARTIALLY_REFUNDED
            : RefundRequestStatus.REFUNDED,
          providerStatus: input.status,
        },
      });
      await this.addEvent(
        request.id,
        partial
          ? RefundRequestStatus.PARTIALLY_REFUNDED
          : RefundRequestStatus.REFUNDED,
        'SYSTEM',
        'SYSTEM',
        'Payment provider confirmed the refund.',
      );
      await this.issueCreditNote(request.id);
      await this.notify(
        request.customerId,
        'Refund completed',
        `Refund for ${request.requestNumber} has been confirmed by the payment provider.`,
        request.id,
      );
      return;
    }

    if (input.status === 'failed') {
      await this.prisma.refundRequest.update({
        where: { id: request.id },
        data: {
          status: RefundRequestStatus.FAILED,
          providerStatus: input.status,
        },
      });
      await this.addEvent(
        request.id,
        RefundRequestStatus.FAILED,
        'SYSTEM',
        'SYSTEM',
        'Payment provider reported a failed refund.',
      );
      await this.notify(
        request.customerId,
        'Refund failed',
        `Refund for ${request.requestNumber} could not be completed. Support will follow up.`,
        request.id,
      );
    }
  }

  private async approve(
    row: {
      id: string;
      order: { orderStatus: OrderStatus; paymentMethod: PaymentMethod };
      requestedAmount: Prisma.Decimal;
    },
    dto: AdminRefundActionDto,
    actor: { id: string; name: string; role: string },
  ) {
    const approvedAmount =
      dto.approvedAmount != null
        ? toMoney(dto.approvedAmount)
        : decimalToNumber(row.requestedAmount);
    if (approvedAmount <= 0) {
      throw new BadRequestException(
        'Approved amount must be greater than zero.',
      );
    }
    if (approvedAmount - decimalToNumber(row.requestedAmount) > 0.009) {
      throw new BadRequestException(
        'Approved amount cannot exceed the requested amount.',
      );
    }
    await this.prisma.refundRequest.update({
      where: { id: row.id },
      data: { approvedAmount, assignedAdminId: actor.id },
    });
    await this.transition(row.id, RefundRequestStatus.APPROVED, actor, dto);

    const delivered = row.order.orderStatus === OrderStatus.DELIVERED;
    const policy = await this.businessConfig.getRefundPolicy();
    if (delivered && policy.inspectionRequired) {
      return this.transition(
        row.id,
        RefundRequestStatus.RETURN_REQUIRED,
        actor,
        dto,
      );
    }
    return this.adminDetail(row.id);
  }

  private async inspect(
    row: {
      id: string;
      order: { hubId: string | null };
      items: Array<{
        id: string;
        productId: string;
        quantity: number;
      }>;
    },
    dto: AdminRefundActionDto,
    actor: { id: string; name: string; role: string },
  ) {
    const accepted = dto.acceptedQty ?? 0;
    const damaged = dto.damagedQty ?? 0;
    const missing = dto.missingQty ?? 0;
    await this.prisma.$transaction(async (tx) => {
      await tx.refundRequest.update({
        where: { id: row.id },
        data: {
          inspectedAt: new Date(),
          inspectionAcceptedQty: accepted,
          inspectionDamagedQty: damaged,
          inspectionMissingQty: missing,
          inspectionNotes: dto.remarks ?? null,
        },
      });
      if (row.order.hubId) {
        let remainingAccepted = accepted;
        let remainingDamaged = damaged;
        for (const item of row.items) {
          const restock = Math.min(remainingAccepted, item.quantity);
          remainingAccepted -= restock;
          const quarantine = Math.min(
            remainingDamaged,
            Math.max(0, item.quantity - restock),
          );
          remainingDamaged -= quarantine;
          if (restock > 0) {
            await this.inventory.restockAccepted(tx, {
              hubId: row.order.hubId,
              productId: item.productId,
              quantity: restock,
              refundRequestId: `${row.id}:${item.id}`,
              actor: actor.name,
            });
            await tx.refundRequestItem.update({
              where: { id: item.id },
              data: { restockedQty: restock },
            });
          }
          if (quarantine > 0) {
            await this.inventory.quarantineDamaged(tx, {
              hubId: row.order.hubId,
              productId: item.productId,
              quantity: quarantine,
              refundRequestId: `${row.id}:${item.id}`,
              actor: actor.name,
            });
            await tx.refundRequestItem.update({
              where: { id: item.id },
              data: { quarantinedQty: quarantine },
            });
          }
        }
      }
    });
    return this.transition(row.id, RefundRequestStatus.INSPECTED, actor, dto);
  }

  private async initiateMoneyRefund(id: string, actorName: string) {
    const row = await this.prisma.refundRequest.findUnique({
      where: { id },
      include: { order: true, payment: true },
    });
    if (!row) throw new NotFoundException('Refund request not found');
    if (
      row.status === RefundRequestStatus.REFUNDED ||
      row.status === RefundRequestStatus.PARTIALLY_REFUNDED ||
      row.status === RefundRequestStatus.REFUND_PROCESSING ||
      row.status === RefundRequestStatus.REFUND_INITIATED
    ) {
      return this.adminDetail(id);
    }
    if (
      row.status !== RefundRequestStatus.APPROVED &&
      row.status !== RefundRequestStatus.INSPECTED &&
      row.status !== RefundRequestStatus.FAILED
    ) {
      throw new BadRequestException(
        'Refund can be initiated only after approval and any required inspection.',
      );
    }

    const amount = decimalToNumber(row.approvedAmount ?? row.requestedAmount);
    if (row.order.paymentMethod === PaymentMethod.RAZORPAY) {
      await this.prisma.refundRequest.update({
        where: { id },
        data: { status: RefundRequestStatus.REFUND_INITIATED },
      });
      await this.addEvent(
        id,
        RefundRequestStatus.REFUND_INITIATED,
        actorName,
        'ADMIN',
        'Refund submitted to Razorpay. Completion depends on provider confirmation.',
      );
      const detail = await this.paymentsService.refundCapturedPayment({
        paymentId: row.paymentId ?? undefined,
        orderId: row.orderId,
        amountPaise: rupeesToPaise(amount),
        reason: `Refund ${row.requestNumber}`,
        idempotencyKey: `refund-request:${row.id}:${rupeesToPaise(amount)}`,
        initiatedBy: actorName,
      });
      const ledger = await this.prisma.refund.findFirst({
        where: { orderId: row.orderId },
        orderBy: { createdAt: 'desc' },
      });
      const processed = ledger?.status === 'APPROVED' && ledger.processedAt;
      await this.prisma.refundRequest.update({
        where: { id },
        data: {
          refundId: ledger?.id ?? null,
          providerRefundId: ledger?.providerRefundId ?? null,
          providerStatus: processed ? 'processed' : 'pending',
          status: processed
            ? RefundRequestStatus.REFUNDED
            : RefundRequestStatus.REFUND_PROCESSING,
        },
      });
      if (processed) {
        await this.addEvent(
          id,
          RefundRequestStatus.REFUNDED,
          'SYSTEM',
          'SYSTEM',
          'Payment provider confirmed the refund.',
        );
        await this.issueCreditNote(id);
      } else {
        await this.addEvent(
          id,
          RefundRequestStatus.REFUND_PROCESSING,
          'SYSTEM',
          'SYSTEM',
          'Waiting for Razorpay confirmation.',
        );
      }
      void detail;
      return this.adminDetail(id);
    }

    await this.prisma.refundRequest.update({
      where: { id },
      data: { status: RefundRequestStatus.REFUND_PROCESSING },
    });
    await this.addEvent(
      id,
      RefundRequestStatus.REFUND_PROCESSING,
      actorName,
      'ADMIN',
      'COD/manual refund requires finance verification before it can be marked paid.',
    );
    await this.notify(
      row.customerId,
      'Refund approved',
      `Refund ${row.requestNumber} is approved. Finance will complete the payout after verification.`,
      id,
    );
    return this.adminDetail(id);
  }

  private async markManualPaid(
    row: {
      id: string;
      customerId: string;
      requestNumber: string;
      order: { paymentMethod: PaymentMethod };
      status: RefundRequestStatus;
    },
    dto: AdminRefundActionDto,
    actor: { id: string; name: string; role: string },
  ) {
    if (row.order.paymentMethod === PaymentMethod.RAZORPAY) {
      throw new BadRequestException(
        'Online payments must be refunded through Razorpay, not marked paid manually.',
      );
    }
    if (!dto.manualTransferRef?.trim()) {
      throw new BadRequestException(
        'Bank or UPI transfer reference is required to mark a manual refund paid.',
      );
    }
    if (
      row.status !== RefundRequestStatus.REFUND_PROCESSING &&
      row.status !== RefundRequestStatus.APPROVED &&
      row.status !== RefundRequestStatus.INSPECTED
    ) {
      throw new BadRequestException(
        'A manual refund can be marked paid only after approval and processing.',
      );
    }
    await this.prisma.refundRequest.update({
      where: { id: row.id },
      data: {
        status: RefundRequestStatus.REFUNDED,
        manualTransferRef: dto.manualTransferRef.trim(),
        manualTransferEvidence: dto.remarks ?? null,
      },
    });
    await this.addEvent(
      row.id,
      RefundRequestStatus.REFUNDED,
      actor.name,
      actor.role,
      `Manual refund verified. Reference ${dto.manualTransferRef.trim()}.`,
    );
    await this.issueCreditNote(row.id);
    await this.notify(
      row.customerId,
      'Refund completed',
      `Refund ${row.requestNumber} has been paid after finance verification.`,
      row.id,
    );
    return this.adminDetail(row.id);
  }

  private async issueCreditNote(refundRequestId: string) {
    const request = await this.prisma.refundRequest.findUnique({
      where: { id: refundRequestId },
      include: { order: { include: { invoice: true } } },
    });
    if (!request?.order.invoice) return;
    const existing = await this.prisma.creditNote.findFirst({
      where: { refundRequestId },
    });
    if (existing) return;
    const year = new Date().getFullYear();
    const seq = await this.prisma.creditNoteNumberSequence.upsert({
      where: { year },
      create: { year, lastValue: 1 },
      update: { lastValue: { increment: 1 } },
    });
    await this.prisma.creditNote.create({
      data: {
        creditNoteNumber: `CN-${year}-${String(seq.lastValue).padStart(6, '0')}`,
        invoiceId: request.order.invoice.id,
        orderId: request.orderId,
        refundRequestId,
        amount: request.approvedAmount ?? request.requestedAmount,
        gstAmount: 0,
        reason: request.reasonCode,
      },
    });
  }

  private async transition(
    id: string,
    status: RefundRequestStatus,
    actor: { id: string; name: string; role: string },
    dto: AdminRefundActionDto,
  ) {
    const current = await this.prisma.refundRequest.findUnique({
      where: { id },
      select: { status: true },
    });
    if (!current) throw new NotFoundException('Refund request not found');
    const allowed = ALLOWED_REFUND_TRANSITIONS[current.status] ?? [];
    if (current.status !== status && !allowed.includes(status)) {
      throw new BadRequestException(
        `Cannot move refund from ${current.status} to ${status}.`,
      );
    }
    await this.prisma.refundRequest.update({
      where: { id },
      data: {
        status,
        ...(dto.customerVisibleRemarks
          ? { customerVisibleRemarks: dto.customerVisibleRemarks }
          : {}),
        ...(dto.remarks ? { internalNotes: dto.remarks } : {}),
      },
    });
    await this.addEvent(
      id,
      status,
      actor.name,
      actor.role,
      dto.customerVisibleRemarks || dto.remarks || dto.reason || status,
      Boolean(dto.customerVisibleRemarks || dto.reason),
    );
    const row = await this.prisma.refundRequest.findUnique({ where: { id } });
    if (row) {
      await this.notify(
        row.customerId,
        `Refund ${status.replace(/_/g, ' ').toLowerCase()}`,
        dto.customerVisibleRemarks ||
          `Your refund request ${row.requestNumber} is now ${status.replace(/_/g, ' ').toLowerCase()}.`,
        row.id,
      );
    }
    return this.adminDetail(id);
  }

  private async addEvent(
    refundRequestId: string,
    status: RefundRequestStatus,
    actor: string,
    actorRole: string,
    remarks: string | null,
    customerVisible = true,
  ) {
    await this.prisma.refundRequestEvent.create({
      data: {
        refundRequestId,
        status,
        actor: actor.slice(0, 120),
        actorRole: actorRole.slice(0, 40),
        remarks,
        customerVisible,
      },
    });
  }

  private async claimedQuantities(orderId: string) {
    const items = await this.prisma.refundRequestItem.findMany({
      where: {
        refundRequest: {
          orderId,
          status: {
            in: [...OPEN_REFUND_STATUSES, 'REFUNDED', 'PARTIALLY_REFUNDED'],
          },
        },
      },
    });
    const map = new Map<string, number>();
    for (const item of items) {
      map.set(
        item.orderItemId,
        (map.get(item.orderItemId) ?? 0) + item.quantity,
      );
    }
    return map;
  }

  private withinWindow(
    order: {
      deliveredAt: Date | null;
      createdAt: Date;
      orderStatus: OrderStatus;
    },
    days: number,
  ) {
    const start = order.deliveredAt ?? order.createdAt;
    const expires = new Date(start.getTime() + days * 24 * 60 * 60 * 1000);
    return (
      Date.now() <= expires.getTime() ||
      PRE_DISPATCH.includes(order.orderStatus)
    );
  }

  private async loadCustomerOrder(customerId: string, orderId: string) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, customerId, deletedAt: null },
      include: { items: true },
    });
    if (!order) throw new NotFoundException('Order not found');
    return order;
  }

  private async nextRequestNumber() {
    const year = new Date().getFullYear();
    const count = await this.prisma.refundRequest.count({
      where: {
        createdAt: {
          gte: new Date(`${year}-01-01`),
          lt: new Date(`${year + 1}-01-01`),
        },
      },
    });
    return `RR-${year}-${String(count + 1).padStart(6, '0')}`;
  }

  private detailInclude() {
    return {
      items: true,
      events: { orderBy: { createdAt: 'asc' as const } },
      evidence: true,
      order: {
        select: { orderNumber: true, paymentMethod: true, paymentStatus: true },
      },
    } satisfies Prisma.RefundRequestInclude;
  }

  private toCustomerDto(
    row: {
      id: string;
      requestNumber: string;
      orderId: string;
      status: RefundRequestStatus;
      reasonCode: string;
      description: string | null;
      preferredResolution: RefundPreferredResolution;
      requestedAmount: Prisma.Decimal;
      approvedAmount: Prisma.Decimal | null;
      customerVisibleRemarks: string | null;
      rejectReason: string | null;
      providerRefundId: string | null;
      providerStatus: string | null;
      refundDestination: Prisma.JsonValue | null;
      items: unknown;
      evidence: unknown;
      events: Array<{
        status: RefundRequestStatus;
        remarks: string | null;
        actorRole: string;
        customerVisible: boolean;
        createdAt: Date;
      }>;
      createdAt: Date;
      updatedAt: Date;
      internalNotes: string | null;
      order?: {
        orderNumber?: string | null;
        paymentMethod?: PaymentMethod | null;
      } | null;
    },
    admin = false,
  ) {
    return {
      id: row.id,
      requestNumber: row.requestNumber,
      orderId: row.orderId,
      orderNumber: row.order?.orderNumber ?? null,
      status: row.status,
      reasonCode: row.reasonCode,
      description: row.description,
      preferredResolution: row.preferredResolution,
      requestedAmount: decimalToNumber(row.requestedAmount),
      approvedAmount:
        row.approvedAmount != null ? decimalToNumber(row.approvedAmount) : null,
      customerVisibleRemarks: row.customerVisibleRemarks,
      rejectReason: row.rejectReason,
      providerRefundId: row.providerRefundId,
      providerStatus: row.providerStatus,
      refundDestination: row.refundDestination ?? null,
      paymentMethod: row.order?.paymentMethod ?? null,
      nextAction: this.nextAction(row.status),
      items: row.items,
      evidence: row.evidence,
      timeline: row.events
        .filter((event) => admin || event.customerVisible)
        .map((event) => ({
          status: event.status,
          remarks: event.remarks,
          actorRole: event.actorRole,
          createdAt: event.createdAt.toISOString(),
        })),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      ...(admin ? { internalNotes: row.internalNotes } : {}),
    };
  }

  private nextAction(status: RefundRequestStatus): string {
    switch (status) {
      case RefundRequestStatus.INFO_REQUIRED:
        return 'Provide the additional information requested by support.';
      case RefundRequestStatus.RETURN_REQUIRED:
      case RefundRequestStatus.PICKUP_SCHEDULED:
        return 'Keep the items ready for pickup or inspection.';
      case RefundRequestStatus.REFUND_PROCESSING:
      case RefundRequestStatus.REFUND_INITIATED:
        return 'Refund is processing with the payment provider or finance team.';
      case RefundRequestStatus.REFUNDED:
      case RefundRequestStatus.PARTIALLY_REFUNDED:
        return 'No further action is required.';
      default:
        return 'Our team is reviewing your request.';
    }
  }

  private async notify(
    customerId: string,
    title: string,
    body: string,
    requestId: string,
  ) {
    await this.notificationService.createForCustomer({
      customerId,
      type: NotificationType.PAYMENT,
      label: 'REFUND',
      title,
      body,
      actionLabel: 'View refund',
      actionRoute: `/refunds/${requestId}`,
      actionVariant: 'outline',
      priority: 8,
    });
  }
}
