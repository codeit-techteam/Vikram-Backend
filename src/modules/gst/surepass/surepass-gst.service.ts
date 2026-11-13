import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  normalizeGstin,
  stateNameFromCode,
  validateGstinFormat,
} from '../utils/gstin.util';
import {
  NormalizedGstVerification,
  SurepassApiEnvelope,
  SurepassGstError,
  SurepassGstinProviderData,
} from './surepass-gst.types';

const ACTIVE_STATUSES = new Set([
  'active',
  'valid',
  'registered',
  'provisional',
]);

@Injectable()
export class SurepassGstService {
  private readonly logger = new Logger(SurepassGstService.name);

  constructor(private readonly configService: ConfigService) {}

  isConfigured(): boolean {
    const token = this.configService.get<string>('surepass.apiToken', '');
    return Boolean(token?.trim());
  }

  /**
   * Calls Surepass production GSTIN verification:
   * POST {SUREPASS_BASE_URL}{SUREPASS_GST_VERIFICATION_ENDPOINT}
   * Body: { id_number: GSTIN }
   * Auth: Authorization: Bearer {SUREPASS_API_TOKEN}
   *
   * Documented product path (Surepass KYC Corporate): /corporate/gstin
   * Production base (default): https://kyc-api.surepass.io/api/v1
   */
  async verifyGstin(rawGstin: string): Promise<NormalizedGstVerification> {
    const format = validateGstinFormat(rawGstin);
    if (!format.valid) {
      throw new SurepassGstError(
        'INVALID_GSTIN',
        format.message ?? 'Invalid GSTIN',
      );
    }

    if (!this.isConfigured()) {
      throw new SurepassGstError(
        'NOT_CONFIGURED',
        'GST verification is not configured on the server',
      );
    }

    const baseUrl = this.configService
      .get<string>('surepass.baseUrl', 'https://kyc-api.surepass.io/api/v1')
      .replace(/\/+$/, '');
    const endpoint = this.configService.get<string>(
      'surepass.gstVerificationEndpoint',
      '/corporate/gstin',
    );
    const path = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
    const url = `${baseUrl}${path}`;
    const token = this.configService.get<string>('surepass.apiToken', '');
    const timeoutMs = this.configService.get<number>(
      'surepass.timeoutMs',
      15000,
    );
    const customerIdHeader = this.configService
      .get<string>('surepass.customerId', '')
      .trim();

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    };
    if (customerIdHeader) {
      headers['X-Customer-Id'] = customerIdHeader;
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ id_number: format.gstin }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const message = String(error);
      const isTimeout =
        message.includes('TimeoutError') ||
        message.includes('aborted') ||
        message.includes('AbortError');
      this.logger.warn(
        `Surepass GST request failed gstin=${this.maskGstin(format.gstin)} timeout=${isTimeout}`,
      );
      throw new SurepassGstError(
        isTimeout ? 'PROVIDER_TIMEOUT' : 'PROVIDER_UNAVAILABLE',
        isTimeout
          ? 'GST verification timed out. Please try again.'
          : 'GST verification service is temporarily unavailable.',
        true,
      );
    }

    if (response.status === 401 || response.status === 403) {
      this.logger.error('Surepass GST authentication failed');
      throw new SurepassGstError(
        'PROVIDER_AUTH',
        'GST verification authentication failed',
        false,
        response.status,
      );
    }

    if (response.status === 429) {
      throw new SurepassGstError(
        'PROVIDER_RATE_LIMIT',
        'Too many GST verification requests. Please wait and try again.',
        true,
        429,
      );
    }

    let envelope: SurepassApiEnvelope;
    try {
      envelope = (await response.json()) as SurepassApiEnvelope;
    } catch {
      throw new SurepassGstError(
        'UNEXPECTED_RESPONSE',
        'Unexpected response from GST verification provider',
        true,
        response.status,
      );
    }

    const providerRef =
      typeof envelope.data?.client_id === 'string'
        ? envelope.data.client_id
        : null;

    this.logger.log(
      `Surepass GST response gstin=${this.maskGstin(format.gstin)} http=${response.status} success=${Boolean(envelope.success)} ref=${providerRef ?? 'n/a'}`,
    );

    if (response.status === 404 || envelope.status_code === 404) {
      throw new SurepassGstError(
        'PROVIDER_NOT_FOUND',
        envelope.message?.trim() || 'GSTIN not found',
        false,
        404,
      );
    }

    if (response.status >= 500 || envelope.status_code === 500) {
      throw new SurepassGstError(
        'PROVIDER_UNAVAILABLE',
        'GST verification service is temporarily unavailable.',
        true,
        response.status,
      );
    }

    if (envelope.success === false) {
      const msg = (envelope.message ?? '').toLowerCase();
      if (msg.includes('invalid') || msg.includes('not found')) {
        throw new SurepassGstError(
          'PROVIDER_NOT_FOUND',
          envelope.message || 'GSTIN could not be verified',
          false,
          envelope.status_code,
        );
      }
      throw new SurepassGstError(
        'UNEXPECTED_RESPONSE',
        envelope.message || 'GST verification failed',
        false,
        envelope.status_code,
      );
    }

    if (!envelope.data || typeof envelope.data !== 'object') {
      throw new SurepassGstError(
        'UNEXPECTED_RESPONSE',
        'GST verification returned no business details',
        false,
        envelope.status_code,
      );
    }

    const normalized = this.normalizeProviderData(format.gstin, envelope.data);

    if (!normalized.isActive) {
      throw new SurepassGstError(
        'INACTIVE_GSTIN',
        `GSTIN registration status is ${normalized.registrationStatus ?? 'inactive/cancelled'}`,
        false,
      );
    }

    if (!normalized.legalName && !normalized.tradeName) {
      throw new SurepassGstError(
        'UNEXPECTED_RESPONSE',
        'GST verification did not return a business name',
        false,
      );
    }

    return normalized;
  }

  normalizeProviderData(
    gstin: string,
    data: SurepassGstinProviderData,
  ): NormalizedGstVerification {
    const normalizedGstin = normalizeGstin(data.gstin ?? gstin);
    const format = validateGstinFormat(normalizedGstin);
    const stateCode = format.stateCode ?? normalizedGstin.slice(0, 2);
    const statusRaw = String(data.gstin_status ?? '').trim();
    const statusLower = statusRaw.toLowerCase();
    const isActive =
      !statusRaw || ACTIVE_STATUSES.has(statusLower) || statusLower === 'active';

    const address =
      typeof data.address === 'string' && data.address.trim()
        ? data.address.trim()
        : this.stringifyAddressDetails(data.address_details);

    const stateFromJurisdiction = this.extractState(
      data.state_jurisdiction ?? null,
    );

    return {
      gstin: format.valid ? format.gstin : normalizedGstin,
      legalName: this.cleanString(data.legal_name) ?? this.cleanString(data.business_name),
      tradeName: this.cleanString(data.business_name),
      registrationStatus: statusRaw || null,
      registrationDate: this.cleanString(data.date_of_registration),
      businessType: this.cleanString(data.constitution_of_business),
      taxpayerType: this.cleanString(data.taxpayer_type),
      registeredAddress: address,
      principalPlaceOfBusiness: address,
      state:
        stateFromJurisdiction ??
        format.stateName ??
        stateNameFromCode(stateCode),
      stateCode,
      panNumber:
        this.cleanString(data.pan_number) ??
        format.pan ??
        normalizedGstin.slice(2, 12),
      centerJurisdiction: this.cleanString(data.center_jurisdiction),
      stateJurisdiction: this.cleanString(data.state_jurisdiction),
      natureOfBusiness: Array.isArray(data.nature_bus_activities)
        ? data.nature_bus_activities.filter((x) => typeof x === 'string')
        : null,
      providerReference:
        typeof data.client_id === 'string' ? data.client_id : null,
      verificationProvider: 'surepass',
      verifiedAt: new Date().toISOString(),
      isActive,
      rawStatus: statusRaw || null,
    };
  }

  private stringifyAddressDetails(
    details: SurepassGstinProviderData['address_details'],
  ): string | null {
    if (!details) return null;
    if (typeof details === 'string') return details.trim() || null;
    if (typeof details !== 'object') return null;

    const parts = [
      details.address_1 ?? details.building_name ?? details.door_number,
      details.street ?? details.road,
      details.location ?? details.locality,
      details.district ?? details.city,
      details.state,
      details.pincode ?? details.pin_code,
    ]
      .map((p) => (typeof p === 'string' ? p.trim() : ''))
      .filter(Boolean);

    return parts.length ? parts.join(', ') : null;
  }

  private extractState(jurisdiction: string | null): string | null {
    if (!jurisdiction?.trim()) return null;
    const cleaned = jurisdiction.trim();
    // Often like "State - Maharashtra" or "MAHARASHTRA"
    const dash = cleaned.split(/[-–—]/).map((s) => s.trim()).filter(Boolean);
    return dash[dash.length - 1] ?? cleaned;
  }

  private cleanString(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length ? trimmed : null;
  }

  private maskGstin(gstin: string): string {
    if (gstin.length < 8) return '***';
    return `${gstin.slice(0, 2)}****${gstin.slice(-3)}`;
  }
}
