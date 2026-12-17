# Razorpay Live Mode — Production Activation

This document covers switching Bajriwala from Razorpay **Test Mode** to **Live Mode**.

The Customer App production binary (`EXPO_PUBLIC_APP_ENV=production`) refuses checkout unless
`GET /api/v1/payments/razorpay/config` returns `{ enabled: true, mode: "live" }`.

## Root cause of “not configured for live charges”

That message is thrown by the Customer App when:

1. `EXPO_PUBLIC_APP_ENV=production`, and
2. Backend config is missing, not enabled, or still `mode: "test"`.

As of the live cutover work, DigitalOcean App Platform must set:

```
RAZORPAY_MODE=live
RAZORPAY_KEY_ID=rzp_live_…
RAZORPAY_KEY_SECRET=…
RAZORPAY_WEBHOOK_SECRET=…
```

Do **not** leave `RAZORPAY_MODE=test` in production. Do **not** mix a live Key ID with `test` mode (or vice versa).

## Environment variables

| Variable | Where | Notes |
|---|---|---|
| `RAZORPAY_KEY_ID` | DigitalOcean secret | Public. Must start with `rzp_live_` in production. |
| `RAZORPAY_KEY_SECRET` | DigitalOcean secret | Backend only. Never in the app, APK, logs, or Git. |
| `RAZORPAY_WEBHOOK_SECRET` | DigitalOcean secret | From Live webhook settings. Different from Key Secret. |
| `RAZORPAY_MODE` | App Platform env | Must be `live` in production. |
| `PAYMENT_PENDING_EXPIRY_MINUTES` | Optional | Default `30`. |
| `PAYMENT_RECONCILE_INTERVAL_MS` | Optional | Default `300000`. `0` disables. |

## DigitalOcean steps

1. Razorpay Dashboard → **Live Mode** → API Keys → copy Key ID + generate Key Secret.
2. App Platform → `bajriwala-backend` → Settings → App-Level Environment Variables:
   - Set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` (secrets).
   - Set `RAZORPAY_MODE=live` (or apply `.do/app.yaml`).
3. Redeploy / restart the service.
4. Confirm:

   ```bash
   curl -sS https://<backend-host>/api/v1/payments/razorpay/config
   # expect: {"data":{"enabled":true,"mode":"live","provider":"razorpay"}}
   ```

5. Check backend logs for `Razorpay live mode with key rzp_live_…` and `Razorpay credentials verified.`

If credentials are wrong you will see `RAZORPAY_AUTH_FAILED` / 401 in logs. Fix the key pair; do not fall back to test mode.

## Live webhook

1. Razorpay Dashboard → **Live Mode** → Account & Settings → Webhooks → Add New Webhook.
2. URL:

   `https://bajriwala-backend-zkuxd.ondigitalocean.app/api/v1/payments/razorpay/webhook`

   (Use the actual production host if it differs.)
3. Secret → store as `RAZORPAY_WEBHOOK_SECRET`.
4. Enable at least:

   - `payment.authorized`
   - `payment.captured`
   - `payment.failed`
   - `order.paid`
   - `refund.created`
   - `refund.processed`
   - `refund.failed`

## Merchant activation / KYC

Website and Android app verification is required but not sufficient. If Razorpay still blocks live charges
(KYC / settlement / payment activation pending), the API will reject order creation. Resolve that in the
Razorpay Dashboard — the app must not bypass it.

## Admin APIs

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/admin/payments` | List gateway payments + summary |
| GET | `/api/v1/admin/payments/:id` | Detail, refunds, webhook history |
| POST | `/api/v1/admin/payments/:id/reconcile` | Pull status from Razorpay |
| POST | `/api/v1/admin/payments/:id/refund` | Full/partial Razorpay refund |
| POST | `/api/v1/admin/finance/refund/:id/approve` | Approves ledger refund; calls Razorpay when linked |

## Customer App

- Native checkout uses `react-native-razorpay` (EAS / custom native build, not Expo Go).
- No Key Secret is bundled. Key ID comes from `create-order`.
- Rebuild the APK/AAB only if checkout SDK or app payment code changed. Env-only backend live cutover does **not** require a new APK if the production app already has the SDK and points at production API.

## Smoke test (real device, small amount)

1. Place a ₹1+ online order with UPI or card.
2. Complete Razorpay Checkout.
3. Confirm order `PAID` in the app, `CAPTURED` in Admin payments, and a Live transaction in Razorpay.
4. Cancel/fail a payment and confirm it does not become paid.
5. COD still places `CASH` orders.
