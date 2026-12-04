import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  BulkNotificationChannel,
  BulkNotificationStatus,
  Prisma,
} from '../../../../generated/prisma/client';
import { PrismaService } from '../../../common/database/prisma.service';
import { EmailService } from '../../../common/email/email.service';
import { AisensyClient } from './aisensy.client';
import {
  readAisensyConfig,
  readEmailNotifyConfig,
} from './aisensy.config';
import {
  backoffDelayMs,
  presentNotification,
  rollupWhatsappStatus,
  type NotificationRow,
  type NotificationView,
} from './bulk-notification.presenter';
import {
  buildAdminTestTemplateParams,
  buildBulkTemplateParams,
  type BulkEnquiryNotifySnapshot,
} from './bulk-notification.formatter';
import { isSameWhatsappDestination } from './bulk-notification.phone';

export interface NotificationDispatchSummary {
  whatsapp: 'PENDING' | 'CONFIG_INCOMPLETE';
  email: 'PENDING' | 'CONFIG_INCOMPLETE';
}

const ACTIVE_SEND_STATUSES: BulkNotificationStatus[] = [
  BulkNotificationStatus.ACCEPTED,
  BulkNotificationStatus.SENT,
  BulkNotificationStatus.DELIVERED,
  BulkNotificationStatus.READ,
];

const notificationInclude = {
  attempts: { orderBy: { createdAt: 'desc' as const } },
} satisfies Prisma.BulkEnquiryNotificationInclude;

@Injectable()
export class BulkNotificationService {
  private readonly logger = new Logger(BulkNotificationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly aisensy: AisensyClient,
    private readonly email: EmailService,
  ) {}

  async enqueueForEnquiry(
    tx: Prisma.TransactionClient,
    enquiry: BulkEnquiryNotifySnapshot,
  ): Promise<NotificationDispatchSummary> {
    const templateParams = buildBulkTemplateParams(enquiry);
    const whatsapp = readAisensyConfig(this.configService);
    const email = readEmailNotifyConfig(this.configService);

    const whatsappState = await this.enqueueWhatsapp(tx, {
      enquiryId: enquiry.id,
      campaignName: whatsapp.campaignName,
      templateName: whatsapp.templateName,
      templateParams,
      providerProblems: whatsapp.problems,
      senderNumber: whatsapp.senderNumber,
    });
    const emailState = await this.enqueueChannel(tx, {
      enquiryId: enquiry.id,
      channel: BulkNotificationChannel.EMAIL,
      campaignName: null,
      templateName: null,
      templateParams,
      recipients: email.problems.length ? [] : email.recipients,
      problems: email.problems,
    });

    return { whatsapp: whatsappState, email: emailState };
  }

  private async enqueueWhatsapp(
    tx: Prisma.TransactionClient,
    input: {
      enquiryId: string;
      campaignName: string;
      templateName: string;
      templateParams: string[];
      providerProblems: string[];
      senderNumber: string;
    },
  ): Promise<'PENDING' | 'CONFIG_INCOMPLETE'> {
    const configured = await tx.whatsappNotificationRecipient.findMany({
      where: {
        notificationType: 'BULK_PROCUREMENT',
        isActive: true,
        deletedAt: null,
      },
      orderBy: { createdAt: 'asc' },
    });
    const recipients = configured.filter(
      (row) =>
        !isSameWhatsappDestination(
          row.normalizedPhoneNumber,
          input.senderNumber,
        ),
    );
    const problems = [...input.providerProblems];
    if (!configured.length) {
      problems.push('No active Bulk Procurement WhatsApp recipients');
    } else if (!recipients.length) {
      problems.push(
        'Active recipients match the WhatsApp sender number and were not used',
      );
    }

    if (problems.length) {
      await this.upsertConfigMissing(tx, {
        enquiryId: input.enquiryId,
        channel: BulkNotificationChannel.WHATSAPP,
        campaignName: input.campaignName,
        templateName: input.templateName,
        templateParams: input.templateParams,
        problems,
      });
      return 'CONFIG_INCOMPLETE';
    }

    for (const recipient of recipients) {
      await tx.bulkEnquiryNotification.upsert({
        where: {
          enquiryId_channel_recipient_sequence: {
            enquiryId: input.enquiryId,
            channel: BulkNotificationChannel.WHATSAPP,
            recipient: recipient.normalizedPhoneNumber,
            sequence: 0,
          },
        },
        update: {},
        create: {
          enquiryId: input.enquiryId,
          recipientId: recipient.id,
          channel: BulkNotificationChannel.WHATSAPP,
          recipient: recipient.normalizedPhoneNumber,
          recipientNameSnapshot: recipient.name,
          sequence: 0,
          campaignName: input.campaignName,
          templateName: input.templateName,
          status: BulkNotificationStatus.PENDING,
          templateParams: input.templateParams,
          nextAttemptAt: new Date(),
        },
      });
    }
    return 'PENDING';
  }

  private async upsertConfigMissing(
    tx: Prisma.TransactionClient,
    input: {
      enquiryId: string;
      channel: BulkNotificationChannel;
      campaignName: string | null;
      templateName: string | null;
      templateParams: string[];
      problems: string[];
    },
  ): Promise<void> {
    await tx.bulkEnquiryNotification.upsert({
      where: {
        enquiryId_channel_recipient_sequence: {
          enquiryId: input.enquiryId,
          channel: input.channel,
          recipient: 'CONFIG_MISSING',
          sequence: 0,
        },
      },
      update: {},
      create: {
        enquiryId: input.enquiryId,
        channel: input.channel,
        recipient: 'CONFIG_MISSING',
        sequence: 0,
        campaignName: input.campaignName,
        templateName: input.templateName,
        status: BulkNotificationStatus.FAILED,
        templateParams: input.templateParams,
        permanentFailure: true,
        failureCode: 'CONFIG_INCOMPLETE',
        failureReason: (
          input.problems.join('; ') ||
          'Notification recipients are not configured'
        ).slice(0, 500),
        nextAttemptAt: new Date(),
      },
    });
  }

  private async enqueueChannel(
    tx: Prisma.TransactionClient,
    input: {
      enquiryId: string;
      channel: BulkNotificationChannel;
      campaignName: string | null;
      templateName: string | null;
      templateParams: string[];
      recipients: string[];
      problems: string[];
    },
  ): Promise<'PENDING' | 'CONFIG_INCOMPLETE'> {
    if (input.problems.length || input.recipients.length === 0) {
      await this.upsertConfigMissing(tx, input);
      return 'CONFIG_INCOMPLETE';
    }

    for (const recipient of input.recipients) {
      await tx.bulkEnquiryNotification.upsert({
        where: {
          enquiryId_channel_recipient_sequence: {
            enquiryId: input.enquiryId,
            channel: input.channel,
            recipient,
            sequence: 0,
          },
        },
        update: {},
        create: {
          enquiryId: input.enquiryId,
          channel: input.channel,
          recipient,
          sequence: 0,
          campaignName: input.campaignName,
          templateName: input.templateName,
          status: BulkNotificationStatus.PENDING,
          templateParams: input.templateParams,
          nextAttemptAt: new Date(),
        },
      });
    }
    return 'PENDING';
  }

  async notificationStats(enquiryWhere: Prisma.BulkEnquiryWhereInput): Promise<{
    whatsappPending: number;
    whatsappFailed: number;
  }> {
    const [whatsappPending, whatsappFailed] = await Promise.all([
      this.prisma.bulkEnquiryNotification.count({
        where: {
          channel: BulkNotificationChannel.WHATSAPP,
          status: {
            in: [
              BulkNotificationStatus.PENDING,
              BulkNotificationStatus.PROCESSING,
              BulkNotificationStatus.RETRYING,
            ],
          },
          enquiry: enquiryWhere,
        },
      }),
      this.prisma.bulkEnquiryNotification.count({
        where: {
          channel: BulkNotificationChannel.WHATSAPP,
          status: BulkNotificationStatus.FAILED,
          NOT: { failureCode: 'SUPERSEDED' },
          enquiry: enquiryWhere,
        },
      }),
    ]);
    return { whatsappPending, whatsappFailed };
  }

  async listForEnquiry(
    enquiryId: string,
    revealRecipient: boolean,
  ): Promise<NotificationView[]> {
    const rows = await this.prisma.bulkEnquiryNotification.findMany({
      where: { enquiryId, NOT: { failureCode: 'SUPERSEDED' } },
      include: notificationInclude,
      orderBy: [{ channel: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map((row) =>
      presentNotification(row as NotificationRow, revealRecipient),
    );
  }

  summarize(rows: Array<{ channel: string; status: string; failureCode: string | null }>): string {
    return rollupWhatsappStatus(rows);
  }

  async retry(
    enquiryId: string,
    notificationId: string,
    revealRecipient: boolean,
  ): Promise<NotificationView> {
    const existing = await this.prisma.bulkEnquiryNotification.findFirst({
      where: { id: notificationId, enquiryId },
      include: notificationInclude,
    });
    if (!existing) throw new NotFoundException('Notification not found');
    if (ACTIVE_SEND_STATUSES.includes(existing.status)) {
      throw new BadRequestException(
        'This notification was already accepted by the provider. Retrying would send a duplicate message.',
      );
    }
    if (existing.status === BulkNotificationStatus.PROCESSING) {
      throw new BadRequestException(
        'This notification is already being processed.',
      );
    }

    if (existing.recipient === 'CONFIG_MISSING') {
      const expanded = await this.expandAfterConfigFix(existing);
      if (expanded) {
        return presentNotification(expanded as NotificationRow, revealRecipient);
      }
      const missing =
        existing.channel === BulkNotificationChannel.WHATSAPP
          ? await this.whatsappConfigProblems()
          : readEmailNotifyConfig(this.configService).problems;
      const blocked = await this.prisma.bulkEnquiryNotification.update({
        where: { id: existing.id },
        data: {
          status: BulkNotificationStatus.FAILED,
          permanentFailure: true,
          failureCode: 'CONFIG_INCOMPLETE',
          failureReason: (
            missing.join('; ') || 'Notification recipients are not configured'
          ).slice(0, 500),
        },
        include: notificationInclude,
      });
      return presentNotification(blocked as NotificationRow, revealRecipient);
    }

    const problems = this.channelProblems(existing.channel);
    if (problems.length) {
      const blocked = await this.prisma.bulkEnquiryNotification.update({
        where: { id: existing.id },
        data: {
          status: BulkNotificationStatus.FAILED,
          permanentFailure: true,
          failureCode: 'CONFIG_INCOMPLETE',
          failureReason: problems.join('; ').slice(0, 500),
        },
        include: notificationInclude,
      });
      return presentNotification(blocked as NotificationRow, revealRecipient);
    }

    const queued = await this.prisma.bulkEnquiryNotification.update({
      where: { id: existing.id },
      data: {
        status: BulkNotificationStatus.PENDING,
        permanentFailure: false,
        failureCode: null,
        failureReason: null,
        nextAttemptAt: new Date(),
      },
      include: notificationInclude,
    });
    return presentNotification(queued as NotificationRow, revealRecipient);
  }

  async resend(
    enquiryId: string,
    notificationId: string,
    revealRecipient: boolean,
    adminId: string,
  ): Promise<NotificationView> {
    const existing = await this.prisma.bulkEnquiryNotification.findFirst({
      where: { id: notificationId, enquiryId },
    });
    if (!existing) throw new NotFoundException('Notification not found');
    if (existing.isTest || !existing.enquiryId) {
      throw new BadRequestException(
        'Test notifications are not resent from an enquiry',
      );
    }
    if (!ACTIVE_SEND_STATUSES.includes(existing.status)) {
      throw new BadRequestException(
        'Only a notification already accepted by the provider can be resent. Use retry for a failed notification.',
      );
    }
    if (existing.recipient === 'CONFIG_MISSING') {
      throw new BadRequestException('This notification has no recipient');
    }

    const latest = await this.prisma.bulkEnquiryNotification.aggregate({
      where: {
        enquiryId: existing.enquiryId,
        channel: existing.channel,
        recipient: existing.recipient,
      },
      _max: { sequence: true },
    });
    const sequence = (latest._max.sequence ?? 0) + 1;
    const created = await this.prisma.bulkEnquiryNotification.create({
      data: {
        enquiryId: existing.enquiryId,
        recipientId: existing.recipientId,
        channel: existing.channel,
        recipient: existing.recipient,
        recipientNameSnapshot: existing.recipientNameSnapshot,
        sequence,
        campaignName: existing.campaignName,
        templateName: existing.templateName,
        templateParams:
          existing.templateParams === null
            ? undefined
            : (existing.templateParams as Prisma.InputJsonValue),
        status: BulkNotificationStatus.PENDING,
        triggeredByAdminId: adminId,
        nextAttemptAt: new Date(),
      },
      include: notificationInclude,
    });
    return presentNotification(created as NotificationRow, revealRecipient);
  }

  private channelProblems(channel: BulkNotificationChannel): string[] {
    if (channel === BulkNotificationChannel.WHATSAPP) {
      return readAisensyConfig(this.configService).problems;
    }
    return readEmailNotifyConfig(this.configService).problems.filter((problem) =>
      problem.includes('SMTP'),
    );
  }

  private async whatsappConfigProblems(): Promise<string[]> {
    const whatsapp = readAisensyConfig(this.configService);
    const configured = await this.prisma.whatsappNotificationRecipient.findMany(
      {
        where: {
          notificationType: 'BULK_PROCUREMENT',
          isActive: true,
          deletedAt: null,
        },
      },
    );
    const eligible = configured.filter(
      (row) =>
        !isSameWhatsappDestination(
          row.normalizedPhoneNumber,
          whatsapp.senderNumber,
        ),
    );
    const problems = [...whatsapp.problems];
    if (!configured.length) {
      problems.push('No active Bulk Procurement WhatsApp recipients');
    } else if (!eligible.length) {
      problems.push(
        'Active recipients match the WhatsApp sender number and were not used',
      );
    }
    return problems;
  }

  private async expandAfterConfigFix(existing: {
    id: string;
    enquiryId: string | null;
    channel: BulkNotificationChannel;
    recipient: string;
    campaignName: string | null;
    templateName: string | null;
    templateParams: Prisma.JsonValue | null;
  }): Promise<NotificationRow | null> {
    if (!existing.enquiryId || existing.recipient !== 'CONFIG_MISSING') {
      return null;
    }
    const whatsapp = readAisensyConfig(this.configService);
    const email = readEmailNotifyConfig(this.configService);
    const isWhatsapp = existing.channel === BulkNotificationChannel.WHATSAPP;
    if (isWhatsapp && whatsapp.problems.length) return null;
    if (!isWhatsapp && email.problems.length) return null;

    const enquiryId = existing.enquiryId;
    const recipients = isWhatsapp
      ? (
          await this.prisma.whatsappNotificationRecipient.findMany({
            where: {
              notificationType: 'BULK_PROCUREMENT',
              isActive: true,
              deletedAt: null,
            },
            orderBy: { createdAt: 'asc' },
          })
        )
          .filter(
            (row) =>
              !isSameWhatsappDestination(
                row.normalizedPhoneNumber,
                whatsapp.senderNumber,
              ),
          )
          .map((row) => ({
            destination: row.normalizedPhoneNumber,
            recipientId: row.id,
            name: row.name,
          }))
      : email.recipients.map((destination) => ({
          destination,
          recipientId: null as string | null,
          name: null as string | null,
        }));
    if (!recipients.length) return null;

    await this.prisma.$transaction(async (tx) => {
      for (const recipient of recipients) {
        await tx.bulkEnquiryNotification.upsert({
          where: {
            enquiryId_channel_recipient_sequence: {
              enquiryId,
              channel: existing.channel,
              recipient: recipient.destination,
              sequence: 0,
            },
          },
          update: {},
          create: {
            enquiryId,
            recipientId: recipient.recipientId,
            channel: existing.channel,
            recipient: recipient.destination,
            recipientNameSnapshot: recipient.name,
            sequence: 0,
            campaignName: isWhatsapp
              ? whatsapp.campaignName
              : existing.campaignName,
            templateName: isWhatsapp
              ? whatsapp.templateName
              : existing.templateName,
            status: BulkNotificationStatus.PENDING,
            templateParams:
              existing.templateParams === null
                ? undefined
                : (existing.templateParams as Prisma.InputJsonValue),
            nextAttemptAt: new Date(),
          },
        });
      }
      await tx.bulkEnquiryNotification.update({
        where: { id: existing.id },
        data: {
          status: BulkNotificationStatus.FAILED,
          permanentFailure: true,
          failureCode: 'SUPERSEDED',
          failureReason: 'Replaced by configured recipient jobs',
        },
      });
    });

    const created = await this.prisma.bulkEnquiryNotification.findFirst({
      where: {
        enquiryId: existing.enquiryId,
        channel: existing.channel,
        status: BulkNotificationStatus.PENDING,
      },
      include: notificationInclude,
      orderBy: { createdAt: 'asc' },
    });
    return (created as NotificationRow | null) ?? null;
  }

  /** Claim and send a small batch. Safe to run from more than one process. */
  async processDue(limit = 20): Promise<number> {
    await this.recoverStaleProcessing();
    let processed = 0;
    for (let i = 0; i < limit; i += 1) {
      const claimed = await this.claimOne();
      if (!claimed) break;
      processed += 1;
      await this.dispatchClaimed(claimed);
    }
    return processed;
  }

  /** Claim one pending job by id. Used for admin test sends. */
  async dispatchNow(id: string): Promise<void> {
    const claimed = await this.prisma.bulkEnquiryNotification.updateMany({
      where: {
        id,
        permanentFailure: false,
        status: {
          in: [
            BulkNotificationStatus.PENDING,
            BulkNotificationStatus.RETRYING,
          ],
        },
      },
      data: {
        status: BulkNotificationStatus.PROCESSING,
        attemptCount: { increment: 1 },
        lastAttemptAt: new Date(),
      },
    });
    if (claimed.count !== 1) return;
    await this.dispatchClaimed({ id });
  }

  private async recoverStaleProcessing(): Promise<void> {
    const staleBefore = new Date(Date.now() - 2 * 60 * 1000);
    await this.prisma.bulkEnquiryNotification.updateMany({
      where: {
        status: BulkNotificationStatus.PROCESSING,
        updatedAt: { lt: staleBefore },
        permanentFailure: false,
      },
      data: {
        status: BulkNotificationStatus.RETRYING,
        nextAttemptAt: new Date(),
        failureCode: 'INTERRUPTED',
        failureReason: 'Processing was interrupted and will be retried',
      },
    });
  }

  private async claimOne(): Promise<{ id: string } | null> {
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      UPDATE "bulk_enquiry_notifications"
      SET "status" = 'PROCESSING'::"BulkNotificationStatus",
          "attempt_count" = "attempt_count" + 1,
          "last_attempt_at" = NOW(),
          "updated_at" = NOW()
      WHERE "id" = (
        SELECT "id" FROM "bulk_enquiry_notifications"
        WHERE "status" IN (
          'PENDING'::"BulkNotificationStatus",
          'RETRYING'::"BulkNotificationStatus"
        )
          AND "permanent_failure" = false
          AND "next_attempt_at" <= NOW()
        ORDER BY "next_attempt_at" ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      RETURNING "id"
    `;
    return rows[0] ?? null;
  }

  private async dispatchClaimed(claimed: { id: string }): Promise<void> {
    const row = await this.prisma.bulkEnquiryNotification.findUnique({
      where: { id: claimed.id },
      include: { enquiry: true },
    });
    if (!row) return;
    if (
      row.providerMessageId &&
      ACTIVE_SEND_STATUSES.includes(row.status)
    ) {
      return;
    }

    try {
      if (row.channel === BulkNotificationChannel.WHATSAPP) {
        await this.dispatchWhatsapp(row);
      } else {
        await this.dispatchEmail(row);
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Notification dispatch failed';
      this.logger.warn(
        `Bulk notification ${row.id} failed before completion: ${row.failureCode ?? 'UNEXPECTED'}`,
      );
      await this.finishFailure(row, {
        retryable: true,
        permanent: false,
        httpStatus: null,
        providerMessageId: null,
        failureCode: 'UNEXPECTED',
        failureReason: message.slice(0, 500),
        responseSummary: null,
      });
    }
  }

  private async dispatchWhatsapp(row: {
    id: string;
    recipient: string;
    recipientId: string | null;
    isTest: boolean;
    attemptCount: number;
    maxAttempts: number;
    templateParams: Prisma.JsonValue | null;
    enquiry: { enquiryNumber: string } | null;
  }): Promise<void> {
    const params = Array.isArray(row.templateParams)
      ? row.templateParams.map((value) => String(value))
      : [];
    if (params.length !== 10 || row.recipient === 'CONFIG_MISSING') {
      await this.finishFailure(row, {
        retryable: false,
        permanent: true,
        httpStatus: null,
        providerMessageId: null,
        failureCode: 'CONFIG_INCOMPLETE',
        failureReason:
          params.length !== 10
            ? 'Template parameters are incomplete'
            : 'WhatsApp recipient is not configured',
        responseSummary: null,
      });
      return;
    }

    const result = await this.aisensy.sendCampaign({
      destination: row.recipient,
      templateParams: params,
      enquiryNumber:
        row.enquiry?.enquiryNumber ?? (row.isTest ? 'ADMIN-TEST' : 'UNKNOWN'),
    });
    if (result.accepted) {
      await this.finishAccepted(row, result);
      return;
    }
    await this.finishFailure(row, result);
  }

  private async dispatchEmail(row: {
    id: string;
    recipient: string;
    attemptCount: number;
    maxAttempts: number;
    templateParams: Prisma.JsonValue | null;
    enquiry: { enquiryNumber: string } | null;
  }): Promise<void> {
    const params = Array.isArray(row.templateParams)
      ? row.templateParams.map((value) => String(value))
      : [];
    const enquiryNumber = row.enquiry?.enquiryNumber ?? 'UNKNOWN';
    const labels = [
      'Enquiry ID',
      'Customer',
      'Mobile',
      'Email',
      'Materials',
      'Delivery location',
      'Delivery requirement',
      'Preferred contact',
      'Notes',
      'Submitted at',
    ];
    const text = labels
      .map((label, index) => `${label}: ${params[index] ?? 'Not provided'}`)
      .join('\n');
    const result = await this.email.sendTextEmail({
      to: row.recipient,
      subject: `Bulk procurement enquiry ${enquiryNumber}`,
      text,
    });
    if (result.sent) {
      await this.finishAccepted(row, {
        httpStatus: null,
        providerMessageId: result.messageId ?? null,
        responseSummary: { mode: result.mode, accepted: true },
      });
      return;
    }
    const unconfigured =
      result.mode === 'unconfigured' || result.mode === 'mock';
    await this.finishFailure(row, {
      retryable: !unconfigured,
      permanent: unconfigured,
      httpStatus: null,
      providerMessageId: null,
      failureCode: unconfigured ? 'CONFIG_INCOMPLETE' : 'EMAIL_FAILED',
      failureReason: (result.error ?? 'Email was not sent').slice(0, 500),
      responseSummary: null,
    });
  }

  private async finishAccepted(
    row: {
      id: string;
      attemptCount: number;
      recipientId?: string | null;
      isTest?: boolean;
    },
    result: {
      httpStatus: number | null;
      providerMessageId: string | null;
      responseSummary: Record<string, unknown> | null;
    },
  ): Promise<void> {
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.bulkEnquiryNotification.update({
        where: { id: row.id },
        data: {
          status: BulkNotificationStatus.ACCEPTED,
          providerMessageId: result.providerMessageId,
          acceptedAt: now,
          failureCode: null,
          failureReason: null,
          permanentFailure: false,
          responseSummary:
            result.responseSummary === null
              ? undefined
              : (result.responseSummary as Prisma.InputJsonValue),
        },
      }),
      this.prisma.bulkEnquiryNotificationAttempt.create({
        data: {
          notificationId: row.id,
          attemptNumber: row.attemptCount,
          outcome: BulkNotificationStatus.ACCEPTED,
          httpStatus: result.httpStatus,
          providerMessageId: result.providerMessageId,
        },
      }),
    ]);
    if (row.recipientId && !row.isTest) {
      await this.prisma.whatsappNotificationRecipient.updateMany({
        where: { id: row.recipientId, deletedAt: null },
        data: { lastNotificationAt: now },
      });
    }
  }

  private async finishFailure(
    row: { id: string; attemptCount: number; maxAttempts: number },
    result: {
      retryable: boolean;
      permanent: boolean;
      httpStatus: number | null;
      providerMessageId: string | null;
      failureCode: string | null;
      failureReason: string | null;
      responseSummary: Record<string, unknown> | null;
    },
  ): Promise<void> {
    const exhausted = row.attemptCount >= row.maxAttempts;
    const willRetry = result.retryable && !result.permanent && !exhausted;
    const status = willRetry
      ? BulkNotificationStatus.RETRYING
      : BulkNotificationStatus.FAILED;
    await this.prisma.$transaction([
      this.prisma.bulkEnquiryNotification.update({
        where: { id: row.id },
        data: {
          status,
          permanentFailure: !willRetry,
          failureCode: result.failureCode,
          failureReason: result.failureReason?.slice(0, 500) ?? null,
          providerMessageId: result.providerMessageId,
          nextAttemptAt: willRetry
            ? new Date(Date.now() + backoffDelayMs(row.attemptCount))
            : undefined,
          responseSummary:
            result.responseSummary === null
              ? undefined
              : (result.responseSummary as Prisma.InputJsonValue),
        },
      }),
      this.prisma.bulkEnquiryNotificationAttempt.create({
        data: {
          notificationId: row.id,
          attemptNumber: row.attemptCount,
          outcome: status,
          httpStatus: result.httpStatus,
          providerMessageId: result.providerMessageId,
          errorCode: result.failureCode,
          errorMessage: result.failureReason?.slice(0, 500) ?? null,
        },
      }),
    ]);
  }

  async applyProviderStatus(input: {
    providerMessageId: string;
    status: 'SENT' | 'DELIVERED' | 'READ' | 'FAILED';
    failureReason?: string | null;
  }): Promise<'updated' | 'ignored' | 'not_found'> {
    const row = await this.prisma.bulkEnquiryNotification.findUnique({
      where: { providerMessageId: input.providerMessageId },
    });
    if (!row) return 'not_found';

    const rank: Record<string, number> = {
      PENDING: 0,
      RETRYING: 0,
      PROCESSING: 1,
      FAILED: 1,
      ACCEPTED: 2,
      SENT: 3,
      DELIVERED: 4,
      READ: 5,
    };
    const incomingRank = rank[input.status] ?? 0;
    const currentRank = rank[row.status] ?? 0;
    if (input.status !== 'FAILED' && incomingRank < currentRank) {
      return 'ignored';
    }
    if (
      input.status === 'FAILED' &&
      (row.status === BulkNotificationStatus.DELIVERED ||
        row.status === BulkNotificationStatus.READ)
    ) {
      return 'ignored';
    }

    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.bulkEnquiryNotification.update({
        where: { id: row.id },
        data: {
          status: input.status as BulkNotificationStatus,
          ...(input.status === 'SENT' ? {} : {}),
          ...(input.status === 'DELIVERED' ? { deliveredAt: now } : {}),
          ...(input.status === 'READ'
            ? { readAt: now, deliveredAt: row.deliveredAt ?? now }
            : {}),
          ...(input.status === 'FAILED'
            ? {
                failureCode: 'PROVIDER_FAILED',
                failureReason: (input.failureReason ?? 'Provider reported failure').slice(
                  0,
                  500,
                ),
                permanentFailure: true,
              }
            : {}),
        },
      }),
      this.prisma.bulkEnquiryNotificationAttempt.create({
        data: {
          notificationId: row.id,
          attemptNumber: row.attemptCount,
          outcome: input.status,
          errorCode: input.status === 'FAILED' ? 'PROVIDER_FAILED' : null,
          errorMessage:
            input.status === 'FAILED'
              ? (input.failureReason ?? 'Provider reported failure').slice(0, 500)
              : null,
        },
      }),
    ]);
    return 'updated';
  }
}
