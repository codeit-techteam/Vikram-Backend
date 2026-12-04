import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AuditAction,
  BulkNotificationChannel,
  BulkNotificationStatus,
  Prisma,
} from '../../../generated/prisma/client';
import { PrismaService } from '../../common/database/prisma.service';
import { BulkNotificationService } from '../../modules/bulk/notifications/bulk-notification.service';
import {
  describeAisensyIntegration,
  readAisensyConfig,
} from '../../modules/bulk/notifications/aisensy.config';
import { buildAdminTestTemplateParams } from '../../modules/bulk/notifications/bulk-notification.formatter';
import {
  isSameWhatsappDestination,
  maskIndianMobile,
  normalizeWhatsappNumber,
} from '../../modules/bulk/notifications/bulk-notification.phone';
import type { AuthenticatedAdmin } from '../auth/admin-jwt.strategy';
import { AuditService } from '../audit/audit.service';
import type {
  ArchiveWhatsappRecipientQueryDto,
  UpdateWhatsappRecipientStatusDto,
  UpsertWhatsappRecipientDto,
} from './dto/admin-whatsapp.dto';

const TEST_COOLDOWN_MS = 2 * 60 * 1000;
const TEST_HOURLY_LIMIT = 5;

const DEPARTMENT_LABELS: Record<string, string> = {
  PROCUREMENT: 'Procurement',
  ADMIN: 'Admin',
  OPERATIONS: 'Operations',
  MANAGEMENT: 'Management',
  OTHER: 'Other',
};

const TYPE_LABELS: Record<string, string> = {
  BULK_PROCUREMENT: 'Bulk Procurement',
};

type RecipientRow = Prisma.WhatsappNotificationRecipientGetPayload<{
  include: {
    createdBy: { select: { fullName: true } };
    updatedBy: { select: { fullName: true } };
  };
}>;

@Injectable()
export class AdminWhatsappService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly notifications: BulkNotificationService,
    private readonly auditService: AuditService,
  ) {}

  async configuration() {
    const config = readAisensyConfig(this.configService);
    const [latestAuth, latestAccepted, stats] = await Promise.all([
      this.prisma.bulkEnquiryNotification.findFirst({
        where: {
          channel: BulkNotificationChannel.WHATSAPP,
          failureCode: 'AUTH',
        },
        orderBy: { updatedAt: 'desc' },
        select: { updatedAt: true },
      }),
      this.prisma.bulkEnquiryNotification.findFirst({
        where: {
          channel: BulkNotificationChannel.WHATSAPP,
          acceptedAt: { not: null },
        },
        orderBy: { acceptedAt: 'desc' },
        select: { acceptedAt: true },
      }),
      this.statistics(),
    ]);
    const recentAuthFailure = Boolean(
      latestAuth &&
        (!latestAccepted?.acceptedAt ||
          latestAuth.updatedAt > latestAccepted.acceptedAt),
    );
    const integration = describeAisensyIntegration(config, recentAuthFailure);
    return {
      integrationStatus: integration.status,
      integrationDetail: integration.detail,
      campaignName: config.campaignName,
      templateName: config.templateName,
      senderConfigured: Boolean(config.senderNumber),
      senderMasked: config.senderNumber
        ? maskIndianMobile(config.senderNumber)
        : null,
      ...stats,
      warning:
        stats.activeRecipients === 0
          ? 'No active Bulk Procurement recipients. New enquiries will be saved, and WhatsApp notification will be marked incomplete.'
          : null,
    };
  }

  async statistics() {
    const [totalRecipients, activeRecipients, inactiveRecipients, failedNotifications, lastSuccess] =
      await Promise.all([
        this.prisma.whatsappNotificationRecipient.count({
          where: { deletedAt: null, notificationType: 'BULK_PROCUREMENT' },
        }),
        this.prisma.whatsappNotificationRecipient.count({
          where: {
            deletedAt: null,
            isActive: true,
            notificationType: 'BULK_PROCUREMENT',
          },
        }),
        this.prisma.whatsappNotificationRecipient.count({
          where: {
            deletedAt: null,
            isActive: false,
            notificationType: 'BULK_PROCUREMENT',
          },
        }),
        this.prisma.bulkEnquiryNotification.count({
          where: {
            channel: BulkNotificationChannel.WHATSAPP,
            status: BulkNotificationStatus.FAILED,
            NOT: { failureCode: 'SUPERSEDED' },
          },
        }),
        this.prisma.bulkEnquiryNotification.findFirst({
          where: {
            channel: BulkNotificationChannel.WHATSAPP,
            acceptedAt: { not: null },
          },
          orderBy: { acceptedAt: 'desc' },
          select: { acceptedAt: true },
        }),
      ]);
    return {
      totalRecipients,
      activeRecipients,
      inactiveRecipients,
      failedNotifications,
      lastSuccessfulSubmissionAt: lastSuccess?.acceptedAt?.toISOString() ?? null,
    };
  }

  async listRecipients() {
    const rows = await this.prisma.whatsappNotificationRecipient.findMany({
      where: { deletedAt: null },
      include: {
        createdBy: { select: { fullName: true } },
        updatedBy: { select: { fullName: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    const lastByRecipient = await this.lastNotificationMap(rows);
    return rows.map((row) => this.present(row, lastByRecipient));
  }

  async createRecipient(
    dto: UpsertWhatsappRecipientDto,
    admin: AuthenticatedAdmin,
  ) {
    const phone = this.parsePhone(dto.countryCode, dto.phoneNumber);
    await this.assertNotSender(phone.normalized);
    try {
      const created = await this.prisma.whatsappNotificationRecipient.create({
        data: {
          name: dto.name.trim(),
          phoneNumber: phone.display,
          normalizedPhoneNumber: phone.normalized,
          countryCode: phone.countryCode,
          department: dto.department,
          notificationType: dto.notificationType,
          isActive: dto.isActive,
          description: dto.description?.trim() || null,
          createdById: admin.id,
          updatedById: admin.id,
        },
        include: {
          createdBy: { select: { fullName: true } },
          updatedBy: { select: { fullName: true } },
        },
      });
      await this.auditService.log({
        adminUserId: admin.id,
        adminEmail: admin.email,
        action: AuditAction.CREATE,
        resource: 'WhatsappNotificationRecipient',
        resourceId: created.id,
        newValue: this.auditSnapshot(created),
      });
      return this.present(created, new Map());
    } catch (error) {
      this.rethrowDuplicate(error);
      throw error;
    }
  }

  async updateRecipient(
    id: string,
    dto: UpsertWhatsappRecipientDto,
    admin: AuthenticatedAdmin,
  ) {
    const existing = await this.findLive(id);
    if (!dto.isActive && existing.isActive) {
      await this.assertNotLastActive(existing.id, dto.confirmStopNotifications);
    }
    const phone = this.parsePhone(dto.countryCode, dto.phoneNumber);
    await this.assertNotSender(phone.normalized);
    try {
      const updated = await this.prisma.whatsappNotificationRecipient.update({
        where: { id: existing.id },
        data: {
          name: dto.name.trim(),
          phoneNumber: phone.display,
          normalizedPhoneNumber: phone.normalized,
          countryCode: phone.countryCode,
          department: dto.department,
          notificationType: dto.notificationType,
          isActive: dto.isActive,
          description: dto.description?.trim() || null,
          updatedById: admin.id,
        },
        include: {
          createdBy: { select: { fullName: true } },
          updatedBy: { select: { fullName: true } },
        },
      });
      await this.auditService.log({
        adminUserId: admin.id,
        adminEmail: admin.email,
        action: AuditAction.UPDATE,
        resource: 'WhatsappNotificationRecipient',
        resourceId: updated.id,
        oldValue: this.auditSnapshot(existing),
        newValue: this.auditSnapshot(updated),
      });
      const last = await this.lastNotificationMap([updated]);
      return this.present(updated, last);
    } catch (error) {
      this.rethrowDuplicate(error);
      throw error;
    }
  }

  async updateStatus(
    id: string,
    dto: UpdateWhatsappRecipientStatusDto,
    admin: AuthenticatedAdmin,
  ) {
    const existing = await this.findLive(id);
    if (!dto.isActive && existing.isActive) {
      await this.assertNotLastActive(existing.id, dto.confirmStopNotifications);
    }
    const updated = await this.prisma.whatsappNotificationRecipient.update({
      where: { id: existing.id },
      data: { isActive: dto.isActive, updatedById: admin.id },
      include: {
        createdBy: { select: { fullName: true } },
        updatedBy: { select: { fullName: true } },
      },
    });
    await this.auditService.log({
      adminUserId: admin.id,
      adminEmail: admin.email,
      action: AuditAction.UPDATE,
      resource: 'WhatsappNotificationRecipient',
      resourceId: updated.id,
      oldValue: { isActive: existing.isActive },
      newValue: { isActive: updated.isActive, name: updated.name },
    });
    const last = await this.lastNotificationMap([updated]);
    return this.present(updated, last);
  }

  async archiveRecipient(
    id: string,
    query: ArchiveWhatsappRecipientQueryDto,
    admin: AuthenticatedAdmin,
  ) {
    const existing = await this.findLive(id);
    if (existing.isActive) {
      await this.assertNotLastActive(existing.id, query.confirmStopNotifications);
    }
    const updated = await this.prisma.whatsappNotificationRecipient.update({
      where: { id: existing.id },
      data: {
        isActive: false,
        deletedAt: new Date(),
        updatedById: admin.id,
      },
    });
    await this.auditService.log({
      adminUserId: admin.id,
      adminEmail: admin.email,
      action: AuditAction.DELETE,
      resource: 'WhatsappNotificationRecipient',
      resourceId: updated.id,
      oldValue: this.auditSnapshot(existing),
      newValue: { deletedAt: updated.deletedAt?.toISOString() ?? null },
    });
    return { id: updated.id, archived: true };
  }

  async sendTest(id: string, confirm: boolean, admin: AuthenticatedAdmin) {
    if (!confirm) {
      throw new BadRequestException('Confirm the test notification before sending');
    }
    const recipient = await this.findLive(id);
    if (!recipient.isActive) {
      throw new BadRequestException(
        'Activate the recipient before sending a test notification',
      );
    }
    await this.assertNotSender(recipient.normalizedPhoneNumber);
    await this.assertTestRateLimit(recipient.id, admin.id);

    const config = readAisensyConfig(this.configService);
    const sentAt = new Date();
    const created = await this.prisma.bulkEnquiryNotification.create({
      data: {
        enquiryId: null,
        recipientId: recipient.id,
        channel: BulkNotificationChannel.WHATSAPP,
        recipient: recipient.normalizedPhoneNumber,
        recipientNameSnapshot: recipient.name,
        sequence: await this.nextTestSequence(recipient.normalizedPhoneNumber),
        isTest: true,
        campaignName: config.campaignName,
        templateName: config.templateName,
        templateParams: buildAdminTestTemplateParams(sentAt),
        status: BulkNotificationStatus.PENDING,
        triggeredByAdminId: admin.id,
        nextAttemptAt: sentAt,
      },
    });

    await this.notifications.dispatchNow(created.id);
    const result = await this.prisma.bulkEnquiryNotification.findUnique({
      where: { id: created.id },
    });
    await this.auditService.log({
      adminUserId: admin.id,
      adminEmail: admin.email,
      action: AuditAction.CREATE,
      resource: 'WhatsappNotificationTest',
      resourceId: created.id,
      newValue: {
        recipientId: recipient.id,
        recipientName: recipient.name,
        status: result?.status ?? created.status,
        providerMessageId: result?.providerMessageId ?? null,
      },
    });

    const accepted = result?.status === BulkNotificationStatus.ACCEPTED;
    return {
      accepted,
      providerMessageId: result?.providerMessageId ?? null,
      status: result?.status ?? created.status,
      failureCode: result?.failureCode ?? null,
      failureReason: result?.failureReason ?? null,
      providerResponse: result?.responseSummary ?? null,
      note: 'API acceptance is not confirmed WhatsApp delivery. Delivery and read times appear only after a provider callback.',
    };
  }

  private async nextTestSequence(destination: string): Promise<number> {
    const latest = await this.prisma.bulkEnquiryNotification.aggregate({
      where: {
        enquiryId: null,
        isTest: true,
        channel: BulkNotificationChannel.WHATSAPP,
        recipient: destination,
      },
      _max: { sequence: true },
    });
    return (latest._max.sequence ?? 0) + 1;
  }

  private async assertTestRateLimit(recipientId: string, adminId: string) {
    const cooldownSince = new Date(Date.now() - TEST_COOLDOWN_MS);
    const recent = await this.prisma.bulkEnquiryNotification.findFirst({
      where: {
        isTest: true,
        recipientId,
        createdAt: { gt: cooldownSince },
      },
      select: { id: true },
    });
    if (recent) {
      throw new HttpException(
        'Wait two minutes before sending another test to this recipient',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const hourCount = await this.prisma.bulkEnquiryNotification.count({
      where: {
        isTest: true,
        triggeredByAdminId: adminId,
        createdAt: { gt: new Date(Date.now() - 60 * 60 * 1000) },
      },
    });
    if (hourCount >= TEST_HOURLY_LIMIT) {
      throw new HttpException(
        'Test notification limit reached. Try again in an hour',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private async findLive(id: string) {
    const row = await this.prisma.whatsappNotificationRecipient.findFirst({
      where: { id, deletedAt: null },
    });
    if (!row) throw new NotFoundException('WhatsApp recipient not found');
    return row;
  }

  private async assertNotLastActive(id: string, confirm?: boolean) {
    const others = await this.prisma.whatsappNotificationRecipient.count({
      where: {
        id: { not: id },
        notificationType: 'BULK_PROCUREMENT',
        isActive: true,
        deletedAt: null,
      },
    });
    if (others > 0 || confirm) return;
    throw new ConflictException({
      message:
        'This is the only active Bulk Procurement recipient. Notifications will stop until another recipient is activated.',
      code: 'ONLY_ACTIVE_RECIPIENT',
    });
  }

  private parsePhone(countryCode: string, phoneNumber: string) {
    const parsed = normalizeWhatsappNumber({ countryCode, phoneNumber });
    if (!parsed.ok) throw new BadRequestException(parsed.message);
    return parsed.phone;
  }

  private async assertNotSender(normalized: string) {
    const sender = readAisensyConfig(this.configService).senderNumber;
    if (isSameWhatsappDestination(normalized, sender)) {
      throw new BadRequestException(
        'This number is the WhatsApp sender. Notification recipients must be a different number.',
      );
    }
  }

  private rethrowDuplicate(error: unknown): void {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      throw new ConflictException(
        'An active recipient with this WhatsApp number already exists',
      );
    }
  }

  private auditSnapshot(row: {
    name: string;
    phoneNumber: string;
    department: string;
    notificationType: string;
    isActive: boolean;
  }) {
    return {
      name: row.name,
      phoneNumber: row.phoneNumber,
      department: row.department,
      notificationType: row.notificationType,
      isActive: row.isActive,
    };
  }

  private async lastNotificationMap(rows: Array<{ id: string; normalizedPhoneNumber: string }>) {
    const map = new Map<string, string>();
    if (!rows.length) return map;
    const sends = await this.prisma.bulkEnquiryNotification.findMany({
      where: {
        channel: BulkNotificationChannel.WHATSAPP,
        isTest: false,
        acceptedAt: { not: null },
        OR: [
          { recipientId: { in: rows.map((row) => row.id) } },
          { recipient: { in: rows.map((row) => row.normalizedPhoneNumber) } },
        ],
      },
      orderBy: { acceptedAt: 'desc' },
      select: { recipientId: true, recipient: true, acceptedAt: true },
    });
    const byPhone = new Map(rows.map((row) => [row.normalizedPhoneNumber, row.id]));
    for (const send of sends) {
      const id = send.recipientId ?? byPhone.get(send.recipient);
      if (!id || map.has(id) || !send.acceptedAt) continue;
      map.set(id, send.acceptedAt.toISOString());
    }
    return map;
  }

  private present(row: RecipientRow, lastByRecipient: Map<string, string>) {
    return {
      id: row.id,
      name: row.name,
      phoneNumber: row.phoneNumber,
      normalizedPhoneNumber: row.normalizedPhoneNumber,
      countryCode: row.countryCode,
      department: row.department,
      departmentLabel: DEPARTMENT_LABELS[row.department] ?? row.department,
      notificationType: row.notificationType,
      notificationTypeLabel:
        TYPE_LABELS[row.notificationType] ?? row.notificationType,
      isActive: row.isActive,
      description: row.description,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      lastNotificationAt:
        lastByRecipient.get(row.id) ??
        row.lastNotificationAt?.toISOString() ??
        null,
      createdByName: row.createdBy?.fullName ?? null,
      updatedByName: row.updatedBy?.fullName ?? null,
    };
  }
}
