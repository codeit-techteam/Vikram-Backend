import { ConfigService } from '@nestjs/config';
import { SurepassGstService } from '../surepass/surepass-gst.service';
import { SurepassGstError } from '../surepass/surepass-gst.types';

describe('SurepassGstService', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  function buildService(overrides: Record<string, unknown> = {}) {
    const values: Record<string, unknown> = {
      'surepass.apiToken': 'test-token',
      'surepass.baseUrl': 'https://kyc-api.surepass.io/api/v1',
      'surepass.gstVerificationEndpoint': '/corporate/gstin',
      'surepass.timeoutMs': 5000,
      'surepass.customerId': '',
      ...overrides,
    };
    const config = {
      get: <T>(key: string, fallback?: T) =>
        (values[key] as T | undefined) ?? fallback,
    } as ConfigService;
    return new SurepassGstService(config);
  }

  it('rejects invalid GSTIN before calling provider', async () => {
    const service = buildService();
    global.fetch = jest.fn();
    await expect(service.verifyGstin('BAD')).rejects.toBeInstanceOf(
      SurepassGstError,
    );
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('throws NOT_CONFIGURED when token missing', async () => {
    const service = buildService({ 'surepass.apiToken': '' });
    await expect(service.verifyGstin('27AAPFU0939F1ZV')).rejects.toMatchObject({
      code: 'NOT_CONFIGURED',
    });
  });

  it('normalizes a successful provider response', async () => {
    const service = buildService();
    global.fetch = jest.fn().mockResolvedValue({
      status: 200,
      json: async () => ({
        success: true,
        status_code: 200,
        message: 'Success',
        data: {
          client_id: 'GSTIN_abc',
          gstin: '27AAPFU0939F1ZV',
          pan_number: 'AAPFU0939F',
          business_name: 'PREMIER TRADE',
          legal_name: 'PREMIER CONSTRUCTION PRIVATE LIMITED',
          gstin_status: 'Active',
          date_of_registration: '2017-07-01',
          constitution_of_business: 'Private Limited Company',
          taxpayer_type: 'Regular',
          state_jurisdiction: 'State - Maharashtra',
          address: 'Level 5, Sky Tower, Mumbai 400051',
        },
      }),
    }) as unknown as typeof fetch;

    const result = await service.verifyGstin('27AAPFU0939F1ZV');
    expect(result.legalName).toBe('PREMIER CONSTRUCTION PRIVATE LIMITED');
    expect(result.tradeName).toBe('PREMIER TRADE');
    expect(result.isActive).toBe(true);
    expect(result.providerReference).toBe('GSTIN_abc');
    expect(result.state).toBe('Maharashtra');
    expect(global.fetch).toHaveBeenCalledWith(
      'https://kyc-api.surepass.io/api/v1/corporate/gstin',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ id_number: '27AAPFU0939F1ZV' }),
      }),
    );
  });

  it('rejects inactive GST registration', async () => {
    const service = buildService();
    global.fetch = jest.fn().mockResolvedValue({
      status: 200,
      json: async () => ({
        success: true,
        status_code: 200,
        data: {
          client_id: 'GSTIN_x',
          gstin: '27AAPFU0939F1ZV',
          legal_name: 'CANCELLED CO',
          gstin_status: 'Cancelled',
        },
      }),
    }) as unknown as typeof fetch;

    await expect(service.verifyGstin('27AAPFU0939F1ZV')).rejects.toMatchObject({
      code: 'INACTIVE_GSTIN',
    });
  });

  it('maps provider 429 to rate limit', async () => {
    const service = buildService();
    global.fetch = jest.fn().mockResolvedValue({
      status: 429,
      json: async () => ({ success: false, message: 'rate' }),
    }) as unknown as typeof fetch;

    await expect(service.verifyGstin('27AAPFU0939F1ZV')).rejects.toMatchObject({
      code: 'PROVIDER_RATE_LIMIT',
      retryable: true,
    });
  });

  it('maps provider auth failure', async () => {
    const service = buildService();
    global.fetch = jest.fn().mockResolvedValue({
      status: 401,
      json: async () => ({ success: false }),
    }) as unknown as typeof fetch;

    await expect(service.verifyGstin('27AAPFU0939F1ZV')).rejects.toMatchObject({
      code: 'PROVIDER_AUTH',
    });
  });
});
