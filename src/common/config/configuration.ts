import {
  normalizeCaCertificate,
  resolveDatabaseUrlFromEnv,
} from '../database/postgres-url';
import { parseCorsOrigins } from './cors.util';
import { REDIS_BULLMQ_ENABLED } from './redis-bullmq.feature';
import { resolveRedisFromEnv } from './redis.config';

function resolveFirebaseConfig() {
  const jsonRaw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (jsonRaw) {
    try {
      const parsed = JSON.parse(jsonRaw) as {
        project_id?: string;
        client_email?: string;
        private_key?: string;
      };
      return {
        projectId: parsed.project_id ?? '',
        clientEmail: parsed.client_email ?? '',
        privateKey: parsed.private_key ?? '',
      };
    } catch {
      // Fall through to discrete env vars.
    }
  }

  return {
    projectId: process.env.FIREBASE_PROJECT_ID ?? '',
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL ?? '',
    privateKey: (process.env.FIREBASE_PRIVATE_KEY ?? '').replace(/^"|"$/g, ''),
  };
}

export default () => ({
  app: {
    name: process.env.APP_NAME ?? 'Bajriwala ERP API',
    env: process.env.NODE_ENV ?? 'development',
    port: parseInt(process.env.PORT ?? '3000', 10),
    apiPrefix: process.env.API_PREFIX ?? 'api',
  },
  cors: {
    origins: parseCorsOrigins(process.env.CORS_ORIGINS),
  },
  database: {
    // Prefer DATABASE_URL; fall back to DATABASE_PRIVATE_URL for DO VPC.
    url: resolveDatabaseUrlFromEnv(),
    caCert: normalizeCaCertificate(
      process.env.DATABASE_CA_CERT ||
        process.env.CA_CERT ||
        process.env.DATABASE_CA,
    ),
    poolMax: parseInt(process.env.DATABASE_POOL_MAX ?? '10', 10),
    poolIdleTimeoutMs: parseInt(
      process.env.DATABASE_POOL_IDLE_TIMEOUT_MS ?? '30000',
      10,
    ),
    connectionTimeoutMs: parseInt(
      process.env.DATABASE_CONNECTION_TIMEOUT_MS ??
        (process.env.NODE_ENV === 'production' ? '15000' : '5000'),
      10,
    ),
  },
  redis: (() => {
    const redis = resolveRedisFromEnv();
    return {
      url: redis.url,
      host: redis.host,
      port: redis.port,
      username: redis.username,
      password: redis.password,
      db: redis.db,
      tls: redis.tls,
    };
  })(),
  swagger: {
    enabled: process.env.SWAGGER_ENABLED !== 'false',
    path: process.env.SWAGGER_PATH ?? 'docs',
  },
  jwt: {
    secret: process.env.JWT_SECRET ?? 'dev-jwt-secret-change-before-production',
    refreshSecret:
      process.env.JWT_REFRESH_SECRET ??
      'dev-jwt-refresh-secret-change-before-production',
    accessExpiresIn: process.env.JWT_EXPIRES_IN ?? '15m',
    refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN ?? '30d',
  },
  otp: {
    /**
     * Fixed login OTP for local/dev only. Ignored when MSG91_ENABLED=true.
     * Set OTP_DEV_BYPASS_ENABLED=false to issue random local OTPs.
     */
    devBypassCode: process.env.OTP_DEV_BYPASS_CODE ?? '123456',
    devBypassEnabled:
      process.env.MSG91_ENABLED === 'true'
        ? false
        : process.env.OTP_DEV_BYPASS_ENABLED !== 'false',
    /** @deprecated Bypass now applies to every phone when enabled. */
    devPhone: process.env.OTP_DEV_PHONE ?? '8240890242',
    expirySeconds: parseInt(
      process.env.MSG91_OTP_EXPIRY_SECONDS ??
        process.env.OTP_EXPIRY_SECONDS ??
        '300',
      10,
    ),
    resendCooldownSeconds: parseInt(
      process.env.MSG91_OTP_RESEND_COOLDOWN_SECONDS ??
        process.env.OTP_RESEND_COOLDOWN_SECONDS ??
        '30',
      10,
    ),
    /**
     * Google Play reviewer OTP allowlist (server-side only).
     * When enabled, the exact PLAY_REVIEW_MOBILE skips MSG91 and accepts PLAY_REVIEW_OTP.
     */
    playReviewEnabled: process.env.PLAY_REVIEW_OTP_ENABLED === 'true',
    playReviewMobile: process.env.PLAY_REVIEW_MOBILE ?? '',
    playReviewOtp: process.env.PLAY_REVIEW_OTP ?? '123456',
  },
  msg91: {
    enabled: process.env.MSG91_ENABLED === 'true',
    authKey: process.env.MSG91_AUTH_KEY ?? '',
    otpTemplateId:
      process.env.MSG91_OTP_TEMPLATE_ID ?? '6af2b8558c461697b9069132',
    senderId: process.env.MSG91_SENDER_ID ?? 'BAJRIW',
    countryCode: process.env.MSG91_COUNTRY_CODE ?? '91',
    otpLength: parseInt(process.env.MSG91_OTP_LENGTH ?? '6', 10),
    otpExpirySeconds: parseInt(
      process.env.MSG91_OTP_EXPIRY_SECONDS ?? '300',
      10,
    ),
    otpResendCooldownSeconds: parseInt(
      process.env.MSG91_OTP_RESEND_COOLDOWN_SECONDS ?? '30',
      10,
    ),
    timeoutMs: parseInt(process.env.MSG91_TIMEOUT_MS ?? '12000', 10),
  },
  shopping: {
    deliveryCharge: parseInt(process.env.DELIVERY_CHARGE ?? '150', 10),
    freeDeliveryThreshold: parseInt(
      process.env.FREE_DELIVERY_THRESHOLD ?? '5000',
      10,
    ),
    hubSearchRadiusKm: parseInt(process.env.HUB_SEARCH_RADIUS_KM ?? '50', 10),
  },
  loyalty: {
    minRedeemOrderValue: parseInt(
      process.env.LOYALTY_MIN_REDEEM_ORDER_VALUE ?? '500',
      10,
    ),
    /** @deprecated use minRedeemOrderValue */
    minRedeemPoints: parseInt(
      process.env.LOYALTY_MIN_REDEEM_ORDER_VALUE ??
        process.env.LOYALTY_MIN_REDEEM_POINTS ??
        '500',
      10,
    ),
    pointValueInr: parseFloat(process.env.LOYALTY_POINT_VALUE_INR ?? '0.01'),
    maxOrderRedeemPercent: parseFloat(
      process.env.LOYALTY_MAX_ORDER_REDEEM_PERCENT ?? '0.3',
    ),
    earnCashbackPercent: parseFloat(
      process.env.LOYALTY_EARN_CASHBACK_PERCENT ?? '1',
    ),
    earnPointsPer100Inr: parseInt(
      process.env.LOYALTY_EARN_POINTS_PER_100_INR ?? '100',
      10,
    ),
    pointsExpiryMonths: parseInt(
      process.env.LOYALTY_POINTS_EXPIRY_MONTHS ?? '12',
      10,
    ),
    welcomeBonus: parseInt(process.env.LOYALTY_WELCOME_BONUS ?? '50', 10),
    firstOrderBonus: parseInt(
      process.env.LOYALTY_FIRST_ORDER_BONUS ?? '50',
      10,
    ),
  },
  deliveryBenefit: {
    freeBikeDeliveries: parseInt(process.env.FREE_BIKE_DELIVERIES ?? '3', 10),
    companyAbsorbedCost: parseFloat(
      process.env.BIKE_DELIVERY_COMPANY_COST ?? '99',
    ),
  },
  scheduler: {
    /** Set SCHEDULER_ENABLED=false to stop BullMQ workers (Redis quota relief). */
    enabled: REDIS_BULLMQ_ENABLED && process.env.SCHEDULER_ENABLED !== 'false',
    membershipCron: process.env.MEMBERSHIP_CRON ?? '0 30 0 * * *',
    loyaltyCron: process.env.LOYALTY_CRON ?? '0 0 1 * * *',
    reportCron: process.env.REPORT_CRON ?? '0 50 23 * * *',
    // Default every 30 minutes — reduces Redis churn vs */10.
    notificationCron: process.env.NOTIFICATION_CRON ?? '0 */30 * * * *',
    jobAttempts: parseInt(process.env.SCHEDULER_JOB_ATTEMPTS ?? '3', 10),
    jobBackoffMs: parseInt(process.env.SCHEDULER_JOB_BACKOFF_MS ?? '5000', 10),
    processorConcurrency: parseInt(
      process.env.SCHEDULER_PROCESSOR_CONCURRENCY ?? '1',
      10,
    ),
    drainDelayMs: parseInt(process.env.SCHEDULER_DRAIN_DELAY_MS ?? '5000', 10),
    stalledIntervalMs: parseInt(
      process.env.SCHEDULER_STALLED_INTERVAL_MS ?? '120000',
      10,
    ),
    lockDurationMs: parseInt(
      process.env.SCHEDULER_LOCK_DURATION_MS ?? '60000',
      10,
    ),
  },
  internal: {
    apiKey: process.env.INTERNAL_API_KEY,
  },
  googleMaps: {
    /**
     * Server-side key for Geocoding and Places web services. Keep this separate
     * from the key shipped in the mobile app: this one should be IP-restricted,
     * the app's key restricted to the Android/iOS Maps SDKs.
     */
    apiKey:
      process.env.GOOGLE_MAPS_SERVER_API_KEY ??
      process.env.GOOGLE_MAPS_API_KEY ??
      '',
    /** Biases Places/Geocoding results; `in` keeps suggestions inside India. */
    region: process.env.GOOGLE_MAPS_REGION ?? 'in',
    timeoutMs: parseInt(process.env.GOOGLE_MAPS_TIMEOUT_MS ?? '8000', 10),
  },
  payment: {
    provider: process.env.PAYMENT_PROVIDER ?? '',
    secret: process.env.PAYMENT_SECRET ?? '',
    webhookSecret: process.env.PAYMENT_WEBHOOK_SECRET ?? '',
    linkBaseUrl:
      process.env.PAYMENT_LINK_BASE_URL ??
      process.env.FRONTEND_URL ??
      'https://pay.bajriwala.com',
    razorpay: {
      keyId: process.env.RAZORPAY_KEY_ID ?? '',
      keySecret: process.env.RAZORPAY_KEY_SECRET ?? '',
      webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET ?? '',
      mode:
        (process.env.RAZORPAY_MODE ?? 'test').toLowerCase() === 'live'
          ? 'live'
          : 'test',
      pendingExpiryMinutes: parseInt(
        process.env.PAYMENT_PENDING_EXPIRY_MINUTES ?? '30',
        10,
      ),
      reconcileIntervalMs: parseInt(
        process.env.PAYMENT_RECONCILE_INTERVAL_MS ?? '300000',
        10,
      ),
    },
  },
  company: {
    name: process.env.COMPANY_NAME ?? 'Bajriwala',
    gstin: process.env.COMPANY_GSTIN ?? '',
    addressLine1: process.env.COMPANY_ADDRESS_LINE1 ?? '',
    addressLine2: process.env.COMPANY_ADDRESS_LINE2 ?? '',
    city: process.env.COMPANY_CITY ?? '',
    state: process.env.COMPANY_STATE ?? 'Maharashtra',
    pincode: process.env.COMPANY_PINCODE ?? '',
    phone: process.env.COMPANY_PHONE ?? '',
    email: process.env.COMPANY_EMAIL ?? '',
    website: process.env.COMPANY_WEBSITE ?? '',
  },
  /**
   * Surepass KYC — GSTIN verification (server-side only).
   * Product: Corporate GSTIN Verification
   * Default production base: https://kyc-api.surepass.io/api/v1
   * Default endpoint: POST /corporate/gstin  body: { id_number }
   */
  surepass: {
    baseUrl:
      process.env.SUREPASS_BASE_URL ?? 'https://kyc-api.surepass.io/api/v1',
    apiToken: process.env.SUREPASS_API_TOKEN ?? '',
    customerId: process.env.SUREPASS_CUSTOMER_ID ?? '',
    gstVerificationEndpoint:
      process.env.SUREPASS_GST_VERIFICATION_ENDPOINT ?? '/corporate/gstin',
    timeoutMs: parseInt(process.env.SUREPASS_TIMEOUT_MS ?? '15000', 10),
  },
  invoice: {
    uploadsDir: process.env.INVOICE_UPLOADS_DIR ?? 'uploads/invoices',
    loyaltyPointValue: parseFloat(
      process.env.LOYALTY_POINT_VALUE ??
        process.env.LOYALTY_POINT_VALUE_INR ??
        '0.01',
    ),
    termsAndConditions:
      process.env.INVOICE_TERMS ??
      '1. This invoice is issued for the supply of construction materials against the referenced order.\n2. Claims for damaged, short, or incorrect goods must be raised with supporting evidence within the published return window.\n3. Legitimate claims for damaged, defective, incorrect, or missing goods are not waived by a general no-return statement.\n4. Subject to applicable Indian tax and consumer-protection law.\n5. E.& O.E.',
    emailEnabled: process.env.INVOICE_EMAIL_ENABLED === 'true',
    verifyBaseUrl:
      process.env.INVOICE_VERIFY_BASE_URL ??
      process.env.PUBLIC_WEBSITE_URL ??
      '',
    verificationSecret:
      process.env.INVOICE_VERIFICATION_SECRET ?? process.env.JWT_SECRET ?? '',
  },
  email: {
    enabled: process.env.EMAIL_ENABLED === 'true',
    from: process.env.EMAIL_FROM ?? 'noreply@bajriwala.com',
    smtpHost: process.env.SMTP_HOST ?? '',
    smtpPort: parseInt(process.env.SMTP_PORT ?? '587', 10),
    smtpUser: process.env.SMTP_USER ?? '',
    smtpPass: process.env.SMTP_PASS ?? '',
    smtpSecure: process.env.SMTP_SECURE === 'true',
  },
  /**
   * AiSensy WhatsApp API campaign. The key stays on the server.
   * Sender number is the connected WhatsApp business account.
   * Recipients are stored in whatsapp_notification_recipients and are not the sender.
   */
  aisensy: {
    enabled: process.env.AISENSY_ENABLED === 'true',
    apiKey: process.env.AISENSY_API_KEY ?? '',
    endpoint:
      process.env.AISENSY_API_ENDPOINT ??
      'https://backend.aisensy.com/campaign/t1/api/v2',
    campaignName:
      process.env.AISENSY_CAMPAIGN_NAME ?? 'Bajriwala Bulk Enquiry Alert',
    templateName:
      process.env.AISENSY_TEMPLATE_NAME ?? 'bajriwala_bulk_enquiry_alert',
    senderNumber: process.env.AISENSY_SENDER_NUMBER ?? '',
    userName:
      process.env.AISENSY_USER_NAME ?? 'Bajriwala Buildtech Private Limited',
    source: process.env.AISENSY_SOURCE ?? 'bulk-procurement-app',
    internalRecipients: process.env.AISENSY_INTERNAL_RECIPIENTS ?? '',
    notifyEmails: process.env.BULK_PROCUREMENT_NOTIFY_EMAILS ?? '',
    timeoutMs: parseInt(process.env.AISENSY_REQUEST_TIMEOUT_MS ?? '15000', 10),
    webhookSecret: process.env.AISENSY_WEBHOOK_SECRET ?? '',
  },
  firebase: resolveFirebaseConfig(),
  r2: {
    provider: process.env.MEDIA_PROVIDER ?? 'r2',
    accountId: process.env.R2_ACCOUNT_ID ?? '',
    accessKeyId: process.env.R2_ACCESS_KEY_ID ?? '',
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY ?? '',
    bucketName: process.env.R2_BUCKET_NAME ?? 'bajriwala',
    publicUrl: process.env.R2_PUBLIC_URL ?? '',
    endpoint:
      process.env.R2_ENDPOINT ||
      (process.env.R2_ACCOUNT_ID
        ? `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`
        : ''),
  },
  voice: {
    provider: process.env.VOICE_TRANSCRIPTION_PROVIDER ?? 'auto',
    openaiApiKey: process.env.OPENAI_API_KEY ?? '',
    openaiModel: process.env.OPENAI_TRANSCRIPTION_MODEL ?? 'whisper-1',
    groqApiKey: process.env.GROQ_API_KEY ?? '',
    groqModel: process.env.GROQ_TRANSCRIPTION_MODEL ?? 'whisper-large-v3-turbo',
    timeoutMs: parseInt(
      process.env.VOICE_TRANSCRIPTION_TIMEOUT_MS ?? '20000',
      10,
    ),
  },
});
