import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { readAisensyConfig } from './aisensy.config';
import { isSameWhatsappDestination } from './bulk-notification.phone';

export interface AisensySendResult {
  accepted: boolean;
  retryable: boolean;
  permanent: boolean;
  httpStatus: number | null;
  providerMessageId: string | null;
  failureCode: string | null;
  failureReason: string | null;
  responseSummary: Record<string, unknown> | null;
}

const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504]);

function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(
      value as Record<string, unknown>,
    )) {
      out[key] = /api.?key|authorization|secret|token|password/i.test(key)
        ? '[redacted]'
        : redact(nested);
    }
    return out;
  }
  return value;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function extractSubmittedMessageId(body: unknown): string | null {
  const record = asRecord(body);
  if (!record) return null;
  const candidates = [
    record.submitted_message_id,
    record.submittedMessageId,
    record.messageId,
    record.message_id,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim().slice(0, 200);
    }
  }
  return null;
}

function bodyIndicatesFailure(body: unknown): boolean {
  const record = asRecord(body);
  if (!record) return false;
  const success = record.success;
  if (
    success === false ||
    success === 'false' ||
    success === 0 ||
    success === '0'
  ) {
    return true;
  }
  return typeof record.error === 'string' && record.error.trim().length > 0;
}

function failureText(body: unknown, fallback: string): string {
  const record = asRecord(body);
  const message =
    (typeof record?.message === 'string' && record.message) ||
    (typeof record?.error === 'string' && record.error) ||
    (typeof record?.errorMessage === 'string' && record.errorMessage) ||
    fallback;
  return message.replace(/\s+/g, ' ').trim().slice(0, 500);
}

@Injectable()
export class AisensyClient {
  private readonly logger = new Logger(AisensyClient.name);

  constructor(private readonly configService: ConfigService) {}

  async sendCampaign(input: {
    destination: string;
    templateParams: string[];
    enquiryNumber: string;
  }): Promise<AisensySendResult> {
    const config = readAisensyConfig(this.configService);
    if (config.problems.length || !config.apiKey) {
      return {
        accepted: false,
        retryable: false,
        permanent: true,
        httpStatus: null,
        providerMessageId: null,
        failureCode: 'CONFIG_INCOMPLETE',
        failureReason: config.problems.join('; ') || 'AiSensy is not configured',
        responseSummary: null,
      };
    }

    if (isSameWhatsappDestination(input.destination, config.senderNumber)) {
      return {
        accepted: false,
        retryable: false,
        permanent: true,
        httpStatus: null,
        providerMessageId: null,
        failureCode: 'SENDER_DESTINATION',
        failureReason:
          'Refusing to send a notification to the WhatsApp sender number',
        responseSummary: null,
      };
    }

    const payload = {
      apiKey: config.apiKey,
      campaignName: config.campaignName,
      destination: input.destination,
      userName: config.userName,
      templateParams: input.templateParams,
      source: config.source,
      media: {},
      buttons: [],
      carouselCards: [],
      location: {},
      attributes: {},
      paramsFallbackValue: {
        FirstName: 'User',
      },
    };

    const destinationTail = input.destination.slice(-4);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.timeoutMs);

    try {
      const response = await fetch(config.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const text = await response.text();
      let parsed: unknown = null;
      if (text) {
        try {
          parsed = JSON.parse(text) as unknown;
        } catch {
          parsed = { message: text.slice(0, 300) };
        }
      }
      const summary = redact(parsed);
      const responseSummary =
        summary && typeof summary === 'object'
          ? (summary as Record<string, unknown>)
          : { message: String(summary ?? '') };

      if (response.ok && !bodyIndicatesFailure(parsed)) {
        const providerMessageId = extractSubmittedMessageId(parsed);
        this.logger.log(
          `AiSensy accepted enquiry ${input.enquiryNumber} for ***${destinationTail}` +
            (providerMessageId ? ` message ${providerMessageId}` : ''),
        );
        return {
          accepted: true,
          retryable: false,
          permanent: false,
          httpStatus: response.status,
          providerMessageId,
          failureCode: null,
          failureReason: null,
          responseSummary,
        };
      }

      const retryable = RETRYABLE_STATUS.has(response.status);
      const failureCode =
        response.status === 401 || response.status === 403
          ? 'AUTH'
          : response.status === 429
            ? 'RATE_LIMIT'
            : retryable
              ? 'PROVIDER_UNAVAILABLE'
              : 'VALIDATION';
      this.logger.warn(
        `AiSensy rejected enquiry ${input.enquiryNumber} for ***${destinationTail} ` +
          `status ${response.status} code ${failureCode}`,
      );
      return {
        accepted: false,
        retryable,
        permanent: !retryable,
        httpStatus: response.status,
        providerMessageId: extractSubmittedMessageId(parsed),
        failureCode,
        failureReason: failureText(parsed, `AiSensy HTTP ${response.status}`),
        responseSummary,
      };
    } catch (error) {
      const aborted = error instanceof Error && error.name === 'AbortError';
      this.logger.warn(
        `AiSensy request failed for enquiry ${input.enquiryNumber} ` +
          `***${destinationTail}: ${aborted ? 'timeout' : 'network'}`,
      );
      return {
        accepted: false,
        retryable: true,
        permanent: false,
        httpStatus: null,
        providerMessageId: null,
        failureCode: aborted ? 'TIMEOUT' : 'NETWORK',
        failureReason: aborted
          ? 'AiSensy request timed out'
          : 'AiSensy request failed before a response',
        responseSummary: null,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
