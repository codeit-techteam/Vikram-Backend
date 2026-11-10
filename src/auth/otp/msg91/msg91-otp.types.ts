export interface Msg91ApiResponse {
  type?: string;
  message?: string;
  request_id?: string;
  code?: string | number;
}

export interface Msg91SendOtpResult {
  requestId: string;
}

export interface Msg91VerifyOtpResult {
  verified: true;
}

export type Msg91FailureKind =
  | 'auth'
  | 'template'
  | 'sender'
  | 'dlt'
  | 'rate_limit'
  | 'invalid_otp'
  | 'expired_otp'
  | 'timeout'
  | 'network'
  | 'delivery'
  | 'unknown';
