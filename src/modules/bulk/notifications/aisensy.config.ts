import { ConfigService } from '@nestjs/config';
import { parseEmailList, parseRecipientList } from './bulk-notification.phone';

export const AISENSY_CAMPAIGN_ENDPOINT =
  'https://backend.aisensy.com/campaign/t1/api/v2';

export const DEFAULT_AISENSY_CAMPAIGN_NAME = 'Bajriwala Bulk Enquiry Alert';
export const DEFAULT_AISENSY_TEMPLATE_NAME = 'bajriwala_bulk_enquiry_alert';
export const DEFAULT_AISENSY_USER_NAME =
  'Bajriwala Buildtech Private Limited';
export const DEFAULT_AISENSY_SOURCE = 'bulk-procurement-app';

export interface AisensyRuntimeConfig {
  enabled: boolean;
  apiKey: string;
  endpoint: string;
  campaignName: string;
  templateName: string;
  senderNumber: string;
  userName: string;
  source: string;
  timeoutMs: number;
  recipients: string[];
  webhookSecret: string;
  problems: string[];
}

export interface EmailNotifyRuntimeConfig {
  enabled: boolean;
  from: string;
  smtpHost: string;
  recipients: string[];
  problems: string[];
}

export function readAisensyConfig(config: ConfigService): AisensyRuntimeConfig {
  const enabled = config.get<boolean>('aisensy.enabled', false);
  const apiKey = (config.get<string>('aisensy.apiKey', '') ?? '').trim();
  const endpoint =
    (config.get<string>('aisensy.endpoint', '') ?? '').trim() ||
    AISENSY_CAMPAIGN_ENDPOINT;
  const campaignName =
    (config.get<string>('aisensy.campaignName', '') ?? '').trim() ||
    DEFAULT_AISENSY_CAMPAIGN_NAME;
  const templateName =
    (config.get<string>('aisensy.templateName', '') ?? '').trim() ||
    DEFAULT_AISENSY_TEMPLATE_NAME;
  const senderNumber = (
    config.get<string>('aisensy.senderNumber', '') ?? ''
  ).trim();
  const userName =
    (config.get<string>('aisensy.userName', '') ?? '').trim() ||
    DEFAULT_AISENSY_USER_NAME;
  const source =
    (config.get<string>('aisensy.source', '') ?? '').trim() ||
    DEFAULT_AISENSY_SOURCE;
  const timeoutMs = config.get<number>('aisensy.timeoutMs', 15000);
  const recipients = parseRecipientList(
    config.get<string>('aisensy.internalRecipients', ''),
  );
  const webhookSecret = (
    config.get<string>('aisensy.webhookSecret', '') ?? ''
  ).trim();

  const problems: string[] = [];
  if (!enabled) problems.push('AISENSY_ENABLED is not true');
  if (!apiKey) problems.push('AISENSY_API_KEY is missing');
  if (apiKey && apiKey.trim().length < 8) {
    problems.push('AISENSY_API_KEY is not a usable key');
  }
  if (!campaignName) problems.push('AISENSY_CAMPAIGN_NAME is missing');
  if (!templateName) problems.push('AISENSY_TEMPLATE_NAME is missing');
  if (!endpoint.startsWith('https://')) {
    problems.push('AISENSY_API_ENDPOINT must use https');
  }

  return {
    enabled,
    apiKey,
    endpoint,
    campaignName,
    templateName,
    senderNumber,
    userName,
    source,
    timeoutMs: Number.isFinite(timeoutMs) ? timeoutMs : 15000,
    recipients,
    webhookSecret,
    problems,
  };
}

export type AisensyIntegrationStatus = 'CONNECTED' | 'NOT_CONFIGURED' | 'ERROR';

/**
 * Connected means the server has the approved campaign, template, https
 * endpoint and a usable API key. It does not mean a live WhatsApp delivery.
 * A recent authentication rejection from AiSensy is reported as Error.
 */
export function describeAisensyIntegration(
  config: AisensyRuntimeConfig,
  recentAuthFailure: boolean,
): { status: AisensyIntegrationStatus; detail: string } {
  if (config.problems.length || !config.enabled || !config.apiKey) {
    return {
      status: 'NOT_CONFIGURED',
      detail: config.problems[0] ?? 'AiSensy is not configured on the server',
    };
  }

  const endpointOk = config.endpoint.includes('/campaign/t1/api/v2');
  const campaignOk = config.campaignName === DEFAULT_AISENSY_CAMPAIGN_NAME;
  const templateOk = config.templateName === DEFAULT_AISENSY_TEMPLATE_NAME;
  if (!endpointOk || !campaignOk || !templateOk) {
    return {
      status: 'ERROR',
      detail:
        'Server campaign settings do not match the approved Bajriwala Bulk Enquiry Alert campaign',
    };
  }
  if (recentAuthFailure) {
    return {
      status: 'ERROR',
      detail: 'AiSensy rejected the API key on the latest submission',
    };
  }
  return {
    status: 'CONNECTED',
    detail:
      'Approved campaign configuration is present on the server. API acceptance is not WhatsApp delivery.',
  };
}

export function readEmailNotifyConfig(
  config: ConfigService,
): EmailNotifyRuntimeConfig {
  const enabled = config.get<boolean>('email.enabled', false);
  const from =
    (config.get<string>('email.from', '') ?? '').trim() ||
    'noreply@bajriwala.com';
  const smtpHost = (config.get<string>('email.smtpHost', '') ?? '').trim();
  const recipients = parseEmailList(
    config.get<string>('aisensy.notifyEmails', ''),
  );
  const problems: string[] = [];
  if (!recipients.length) {
    problems.push('BULK_PROCUREMENT_NOTIFY_EMAILS has no valid address');
  }
  if (!enabled || !smtpHost) {
    problems.push('SMTP email transport is not configured');
  }
  return { enabled, from, smtpHost, recipients, problems };
}
