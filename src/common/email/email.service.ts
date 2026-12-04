import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface SendInvoiceEmailInput {
  to: string;
  customerName: string;
  invoiceNumber: string;
  orderNumber: string;
  pdfBuffer: Buffer;
  pdfFilename: string;
}

export interface EmailSendResult {
  sent: boolean;
  messageId?: string;
  mode: 'mock' | 'smtp' | 'unconfigured';
  error?: string;
}

export interface SendTextEmailInput {
  to: string;
  subject: string;
  text: string;
}

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);

  constructor(private readonly configService: ConfigService) {}

  async sendInvoiceEmail(
    input: SendInvoiceEmailInput,
  ): Promise<EmailSendResult> {
    const enabled = this.configService.get<boolean>('email.enabled', false);
    const from = this.configService.get<string>(
      'email.from',
      'noreply@bajriwala.com',
    );

    if (!enabled) {
      this.logger.log(
        `[MOCK EMAIL] Invoice ${input.invoiceNumber} → ${input.to} (${input.pdfFilename}, ${input.pdfBuffer.length} bytes)`,
      );
      return {
        sent: true,
        messageId: `mock-${Date.now()}`,
        mode: 'mock',
      };
    }

    // SMTP integration point — wire nodemailer or @nestjs-modules/mailer here
    const smtpHost = this.configService.get<string>('email.smtpHost', '');
    if (!smtpHost) {
      this.logger.warn(
        `EMAIL_ENABLED=true but SMTP_HOST is empty — falling back to mock for ${input.to}`,
      );
      return {
        sent: false,
        mode: 'mock',
        error: 'SMTP not configured',
      };
    }

    this.logger.log(
      `[SMTP READY] Would send invoice ${input.invoiceNumber} from ${from} to ${input.to} via ${smtpHost}`,
    );

    return {
      sent: false,
      mode: 'smtp',
      error:
        'SMTP transport not yet wired — configure nodemailer in EmailService',
    };
  }

  async sendTextEmail(input: SendTextEmailInput): Promise<EmailSendResult> {
    const enabled = this.configService.get<boolean>('email.enabled', false);
    const from = this.configService.get<string>(
      'email.from',
      'noreply@bajriwala.com',
    );
    const smtpHost = this.configService.get<string>('email.smtpHost', '');
    if (!enabled || !smtpHost) {
      return {
        sent: false,
        mode: 'unconfigured',
        error: 'Email transport is not configured',
      };
    }
    return this.deliverSmtp({ ...input, from });
  }

  private async deliverSmtp(input: {
    to: string;
    subject: string;
    text: string;
    from: string;
  }): Promise<EmailSendResult> {
    const smtpHost = this.configService.get<string>('email.smtpHost', '');
    const smtpPort = this.configService.get<number>('email.smtpPort', 587);
    const smtpUser = this.configService.get<string>('email.smtpUser', '');
    const smtpPass = this.configService.get<string>('email.smtpPass', '');
    const smtpSecure = this.configService.get<boolean>('email.smtpSecure', false);

    try {
      const nodemailer = await import('nodemailer');
      const transport = nodemailer.createTransport({
        host: smtpHost,
        port: smtpPort,
        secure: smtpSecure,
        auth: smtpUser ? { user: smtpUser, pass: smtpPass } : undefined,
        connectionTimeout: 15_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
      });
      const info = await transport.sendMail({
        from: input.from,
        to: input.to,
        subject: input.subject,
        text: input.text,
      });
      return {
        sent: true,
        mode: 'smtp',
        messageId: typeof info.messageId === 'string' ? info.messageId : undefined,
      };
    } catch (error) {
      const missing =
        error instanceof Error &&
        'code' in error &&
        (error as { code?: string }).code === 'ERR_MODULE_NOT_FOUND';
      this.logger.warn(
        missing
          ? 'Email transport package is not installed'
          : 'SMTP send failed',
      );
      return {
        sent: false,
        mode: missing ? 'unconfigured' : 'smtp',
        error: missing
          ? 'Email transport is not installed'
          : 'SMTP send failed',
      };
    }
  }
}
