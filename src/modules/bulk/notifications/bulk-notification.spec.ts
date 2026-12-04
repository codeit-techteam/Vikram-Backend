jest.mock('../../../../generated/prisma/client', () => ({
  BulkEnquiryStatus: {
    NEW: 'NEW',
    ASSIGNED: 'ASSIGNED',
    CONTACTED: 'CONTACTED',
    IN_PROGRESS: 'IN_PROGRESS',
    QUOTE_PREPARED: 'QUOTE_PREPARED',
    QUOTE_SENT: 'QUOTE_SENT',
    QUOTED: 'QUOTED',
    NEGOTIATION: 'NEGOTIATION',
    CONVERTED: 'CONVERTED',
    ORDER_CREATED: 'ORDER_CREATED',
    COMPLETED: 'COMPLETED',
    REJECTED: 'REJECTED',
    CANCELLED: 'CANCELLED',
    EXPIRED: 'EXPIRED',
  },
  BulkDeliveryRequirement: {
    IMMEDIATE: 'IMMEDIATE',
    TODAY: 'TODAY',
    TOMORROW: 'TOMORROW',
    WITHIN_3_DAYS: 'WITHIN_3_DAYS',
    WITHIN_1_WEEK: 'WITHIN_1_WEEK',
    FLEXIBLE: 'FLEXIBLE',
  },
  BulkPreferredContact: {
    CALL: 'CALL',
    WHATSAPP: 'WHATSAPP',
    BOTH: 'BOTH',
  },
}));

import {
  buildBulkTemplateParams,
  formatIndiaDateTime,
  templateParamsContainPlaceholder,
  type BulkEnquiryNotifySnapshot,
} from './bulk-notification.formatter';
import {
  maskEmail,
  maskIndianMobile,
  normalizeIndianWhatsappDestination,
  normalizeWhatsappNumber,
  parseRecipientList,
} from './bulk-notification.phone';
import { describeAisensyIntegration } from './aisensy.config';
import { hasAdminPermission, ADMIN_PERMISSIONS } from '../../../admin/constants/admin-rbac.constants';
import { parseAisensyStatusCallback } from './aisensy-webhook.parser';
import {
  backoffDelayMs,
  rollupWhatsappStatus,
} from './bulk-notification.presenter';
import { extractSubmittedMessageId } from './aisensy.client';

const snapshot: BulkEnquiryNotifySnapshot = {
  id: 'enq-1',
  enquiryNumber: 'BULK-2026-000003',
  customerName: 'Rahul Sharma',
  customerPhone: '9876543210',
  customerEmail: 'rahul@example.com',
  companyName: 'Sharma Constructions',
  materialCategoriesJson: [
    { name: 'Cement', quantity: 500, unit: 'Bags' },
    { name: 'Sand', quantity: 100, unit: 'CFT' },
    { name: 'Aggregate', quantity: 50, unit: 'MT' },
  ],
  materialCategoryName: 'Cement',
  expectedQuantity: 500,
  expectedUnit: 'Bags',
  location: 'Sector 62, Noida',
  addressLine: 'Plot 12',
  city: 'Noida',
  state: 'UP',
  pincode: '201301',
  deliveryRequirement: 'WITHIN_3_DAYS',
  preferredContact: 'WHATSAPP',
  additionalNotes: 'Call before dispatch',
  createdAt: new Date('2026-12-04T07:48:00.000Z'),
};

describe('bulk notification formatting', () => {
  it('maps the ten approved template parameters in order', () => {
    const params = buildBulkTemplateParams(snapshot);
    expect(params).toHaveLength(10);
    expect(params[0]).toBe('BULK-2026-000003');
    expect(params[1]).toContain('Rahul Sharma');
    expect(params[1]).toContain('Sharma Constructions');
    expect(params[2]).toBe('9876543210');
    expect(params[3]).toBe('rahul@example.com');
    expect(params[4]).toBe('Cement: 500 Bags; Sand: 100 CFT; Aggregate: 50 MT');
    expect(params[5]).toContain('Plot 12');
    expect(params[5]).toContain('201301');
    expect(params[6]).toBe('Within 3 days');
    expect(params[7]).toBe('WhatsApp');
    expect(params[8]).toBe('Call before dispatch');
    expect(params[9]).toContain('IST');
    expect(templateParamsContainPlaceholder(params)).toBe(false);
  });

  it('formats submission time in India timezone', () => {
    expect(formatIndiaDateTime(new Date('2026-12-04T07:48:00.000Z'))).toContain(
      '04',
    );
    expect(formatIndiaDateTime(new Date('2026-12-04T07:48:00.000Z'))).toContain(
      'IST',
    );
  });

  it('normalises Indian mobiles and ignores the sender-only junk', () => {
    expect(normalizeIndianWhatsappDestination('+91 98765 43210')).toBe(
      '919876543210',
    );
    expect(normalizeIndianWhatsappDestination('919211899956')).toBe(
      '919211899956',
    );
    expect(normalizeIndianWhatsappDestination('12345')).toBeNull();
    expect(parseRecipientList('9876543210, 9876543210, +91 9123456780')).toEqual(
      ['919876543210', '919123456780'],
    );
    expect(maskIndianMobile('919876543210')).toBe('••••••3210');
    expect(maskEmail('ops@bajriwala.com')).toBe('o•••@bajriwala.com');
  });

  it('normalises international numbers and rejects the sender handset shape for India', () => {
    const india = normalizeWhatsappNumber({
      countryCode: '+91',
      phoneNumber: '98765 43210',
    });
    expect(india.ok && india.phone.normalized).toBe('919876543210');
    expect(india.ok && india.phone.display).toBe('+91 98765 43210');
    expect(
      normalizeWhatsappNumber({ countryCode: '+91', phoneNumber: '12345' }).ok,
    ).toBe(false);
    const us = normalizeWhatsappNumber({
      countryCode: '+1',
      phoneNumber: '2025550147',
    });
    expect(us.ok && us.phone.normalized).toBe('12025550147');
  });

  it('does not report Connected unless the approved campaign is configured', () => {
    const base = {
      enabled: true,
      apiKey: 'live-key-value',
      endpoint: 'https://backend.aisensy.com/campaign/t1/api/v2',
      campaignName: 'Bajriwala Bulk Enquiry Alert',
      templateName: 'bajriwala_bulk_enquiry_alert',
      senderNumber: '919211899956',
      userName: 'Bajriwala',
      source: 'bulk-procurement-app',
      timeoutMs: 15000,
      recipients: [],
      webhookSecret: '',
      problems: [],
    };
    expect(describeAisensyIntegration(base, false).status).toBe('CONNECTED');
    expect(
      describeAisensyIntegration(
        { ...base, enabled: false, problems: ['AISENSY_ENABLED is not true'] },
        false,
      ).status,
    ).toBe('NOT_CONFIGURED');
    expect(describeAisensyIntegration(base, true).status).toBe('ERROR');
  });

  it('denies recipient management to customer executives', () => {
    expect(
      hasAdminPermission(
        'CUSTOMER_EXECUTIVE',
        ADMIN_PERMISSIONS.WHATSAPP_RECIPIENTS_CREATE,
      ),
    ).toBe(false);
    expect(
      hasAdminPermission(
        'WAREHOUSE_MANAGER',
        ADMIN_PERMISSIONS.WHATSAPP_NOTIFICATIONS_TEST,
      ),
    ).toBe(false);
    expect(
      hasAdminPermission(
        'CUSTOMER_EXECUTIVE',
        ADMIN_PERMISSIONS.WHATSAPP_NOTIFICATIONS_RETRY,
      ),
    ).toBe(true);
    expect(
      hasAdminPermission(
        'SUPER_ADMIN',
        ADMIN_PERMISSIONS.WHATSAPP_NOTIFICATIONS_RESEND,
      ),
    ).toBe(true);
  });

  it('does not treat API acceptance as delivery', () => {
    expect(
      rollupWhatsappStatus([
        { channel: 'WHATSAPP', status: 'ACCEPTED', failureCode: null },
      ]),
    ).toBe('ACCEPTED');
    expect(
      rollupWhatsappStatus([
        {
          channel: 'WHATSAPP',
          status: 'FAILED',
          failureCode: 'CONFIG_INCOMPLETE',
        },
      ]),
    ).toBe('CONFIG_INCOMPLETE');
    expect(backoffDelayMs(1)).toBe(30_000);
    expect(backoffDelayMs(4)).toBe(1_800_000);
  });

  it('reads submitted_message_id and provider callback status', () => {
    expect(
      extractSubmittedMessageId({ submitted_message_id: 'msg-1', success: true }),
    ).toBe('msg-1');
    expect(
      parseAisensyStatusCallback({
        submitted_message_id: 'msg-1',
        status: 'delivered',
      }),
    ).toEqual({
      providerMessageId: 'msg-1',
      status: 'DELIVERED',
      failureReason: null,
    });
    expect(
      parseAisensyStatusCallback({
        data: { message: { messageId: 'msg-2', event: 'message.read' } },
      }).status,
    ).toBe('READ');
  });
});
