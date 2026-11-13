/**
 * Normalized internal GST verification payload.
 * Only fields actually returned (or safely derived) from Surepass are populated.
 */
export interface NormalizedGstVerification {
  gstin: string;
  legalName: string | null;
  tradeName: string | null;
  registrationStatus: string | null;
  registrationDate: string | null;
  businessType: string | null;
  taxpayerType: string | null;
  registeredAddress: string | null;
  principalPlaceOfBusiness: string | null;
  state: string | null;
  stateCode: string | null;
  panNumber: string | null;
  centerJurisdiction: string | null;
  stateJurisdiction: string | null;
  natureOfBusiness: string[] | null;
  providerReference: string | null;
  verificationProvider: 'surepass';
  verifiedAt: string;
  isActive: boolean;
  rawStatus: string | null;
}

export interface SurepassGstinProviderData {
  client_id?: string;
  gstin?: string;
  pan_number?: string;
  business_name?: string;
  legal_name?: string;
  center_jurisdiction?: string;
  state_jurisdiction?: string;
  date_of_registration?: string;
  constitution_of_business?: string;
  taxpayer_type?: string;
  gstin_status?: string;
  date_of_cancellation?: string | null;
  address?: string;
  address_details?: Record<string, unknown> | string | null;
  nature_bus_activities?: string[];
  filing_status?: string[];
  [key: string]: unknown;
}

export interface SurepassApiEnvelope {
  success?: boolean;
  status_code?: number;
  message?: string;
  message_code?: string;
  data?: SurepassGstinProviderData | null;
}

export type SurepassGstErrorCode =
  | 'NOT_CONFIGURED'
  | 'INVALID_GSTIN'
  | 'PROVIDER_AUTH'
  | 'PROVIDER_RATE_LIMIT'
  | 'PROVIDER_TIMEOUT'
  | 'PROVIDER_UNAVAILABLE'
  | 'PROVIDER_NOT_FOUND'
  | 'INACTIVE_GSTIN'
  | 'UNEXPECTED_RESPONSE';

export class SurepassGstError extends Error {
  constructor(
    readonly code: SurepassGstErrorCode,
    message: string,
    readonly retryable = false,
    readonly providerStatus?: number,
  ) {
    super(message);
    this.name = 'SurepassGstError';
  }
}
