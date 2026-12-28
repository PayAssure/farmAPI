# PayAssure payment status integration

## Flow overview

The frontend starts a job and M-Pesa STK push with `POST /jobs`. The endpoint creates the job and payment, returns an immediate `paymentId`, and starts Daraja asynchronously. Poll `GET /payments/:paymentId/status` every 2-3 seconds until `final` is true.

The intended states are `INITIATING`, `PENDING`, `PROCESSING`, `SUCCESS`, `FAILED`, `CANCELLED`, and `TIMEOUT`. A user can only poll payments for their authenticated linked party.

## Endpoints

### Start payment

- Method/path: `POST /jobs`
- Authentication: Bearer access token. The linked account must be the `DRIVER` in `driverId`.
- Request body:

```json
{
  "driverId": "party_driver_seed_1",
  "tractorId": "tractor_seed_1",
  "farmerPhone": "254700000010",
  "acres": 3,
  "idempotencyKey": "checkout-frontend-123"
}
```

`farmerPhone` accepts `254XXXXXXXXX` or `07XXXXXXXX`. `acres` must be a positive integer. Send the same `idempotencyKey` or `x-payassure-idempotency-key` header for a retry/double tap.

Initial response:

```json
{
  "jobId": "c...",
  "paymentId": "c...",
  "total": 7500,
  "status": "INITIATING"
}
```

The endpoint also preserves `jobId`, `total`, and `status` fields for existing integrations. `status` is an immediate response field and may move independently while Daraja starts.

On Daraja acceptance, polling should soon show:

```json
{
  "paymentId": "c...",
  "status": "PENDING",
  "message": "M-Pesa prompt sent. Enter your PIN on your phone.",
  "failureReason": null,
  "resultCode": 0,
  "receiptNumber": null,
  "expiresAt": "2026-12-28T19:00:00.000Z",
  "completedAt": null,
  "final": false
}
```

If Daraja cannot initiate the request:

```json
{
  "paymentId": "c...",
  "status": "FAILED",
  "message": "M-Pesa could not initiate the payment.",
  "failureReason": "STK_REQUEST_FAILED",
  "resultCode": null,
  "receiptNumber": null,
  "expiresAt": "2026-12-28T19:00:00.000Z",
  "completedAt": "2026-12-28T18:55:10.000Z",
  "final": true
}
```

### Payment status

- Method/path: `GET /payments/:paymentId/status`
- Authentication: Bearer access token required.
- Request body: none.
- Response fields: `paymentId`, `status`, `message`, `failureReason`, `resultCode`, `receiptNumber`, `expiresAt`, `completedAt`, `final`.

Example success:

```json
{
  "paymentId": "c...",
  "status": "SUCCESS",
  "message": "Payment succeeded",
  "failureReason": null,
  "resultCode": 0,
  "receiptNumber": "QAA1...",
  "expiresAt": "2026-12-28T19:00:00.000Z",
  "completedAt": "2026-12-28T18:56:15.000Z",
  "final": true
}
```

Example cancelled:

```json
{
  "paymentId": "c...",
  "status": "CANCELLED",
  "message": "Payment cancelled by the customer.",
  "failureReason": "CUSTOMER_CANCELLED",
  "resultCode": 1032,
  "receiptNumber": null,
  "expiresAt": "2026-12-28T19:00:00.000Z",
  "completedAt": "2026-12-28T18:56:05.000Z",
  "final": true
}
```

Example timeout:

```json
{
  "paymentId": "c...",
  "status": "TIMEOUT",
  "message": "The payment prompt timed out.",
  "failureReason": "PROMPT_TIMEOUT",
  "resultCode": 1037,
  "receiptNumber": null,
  "expiresAt": "2026-12-28T19:00:00.000Z",
  "completedAt": "2026-12-28T18:56:20.000Z",
  "final": true
}
```

Example failed:

```json
{
  "paymentId": "c...",
  "status": "FAILED",
  "message": "The payment failed because of insufficient funds.",
  "failureReason": "INSUFFICIENT_FUNDS",
  "resultCode": 1,
  "receiptNumber": null,
  "expiresAt": "2026-12-28T19:00:00.000Z",
  "completedAt": "2026-12-28T18:56:10.000Z",
  "final": true
}
```

Unknown or unauthorized payment IDs return a payment-not-found result with `status: FAILED`, `failureReason: PAYMENT_NOT_FOUND`, and `final: true`.

### M-Pesa callback

- Method/path: `POST /payments/callbacks/mpesa`
- Authentication: Daraja webhook; no frontend bearer token. The backend processes the callback and always returns Daraja's acknowledgement response.
- Request body: Daraja `Body.stkCallback` payload.
- Response:

```json
{ "ResultCode": 0, "ResultDesc": "Accepted" }
```

If `MPESA_CALLBACK_SIGNATURE` is configured, callback requests must include `x-payassure-signature` matching the configured value or the SHA-256 body digest in `sha256=<hex>` form. Daraja normally does not provide a custom signature, so leave this unset unless your Daraja/proxy setup supplies/requires it.

## Statuses

| Status | Meaning | Final |
|---|---|---|
| `INITIATING` | Payment record exists and Daraja request is being sent. | No |
| `PENDING` | Daraja accepted the request; customer should enter PIN. | No |
| `PROCESSING` | Backend is confirming an outcome (normally reconciliation). | No |
| `SUCCESS` | Callback confirmed a valid successful collection. | Yes |
| `FAILED` | Request or collection failed. | Yes |
| `CANCELLED` | Customer dismissed/cancelled the prompt (`1032`). | Yes |
| `TIMEOUT` | Prompt expired or Daraja reported timeout (`1037`). | Yes |

## Processing rule and known limitations

Daraja callbacks do not expose a reliable "PIN entered" signal. Therefore normal frontend polling will usually go `INITIATING -> PENDING -> SUCCESS/FAILED/CANCELLED/TIMEOUT`. `PROCESSING` is used only by backend reconciliation after an expired `PENDING`/`PROCESSING` payment is being queried, or by a Daraja setup that adds a provider signal; the backend should not be assumed to set it after PIN entry. Do not infer PIN entry from `PROCESSING`.

The scheduled reconciliation queries expired payments with Daraja STK Query. It maps 1032 to `CANCELLED`, 1037 to `TIMEOUT`, and other nonzero outcomes to `FAILED`. Result code 0 cannot safely credit an account without callback receipt metadata, so reconciliation leaves it in `PROCESSING` while awaiting the callback receipt rather than assuming success.

## Polling advice

- Poll every 2-3 seconds.
- Stop immediately when `final === true`.
- Maximum frontend duration: 5 minutes from receiving `paymentId`. The backend expiry is `expiresAt`, typically 5 minutes after creation.
- If the maximum duration or `expiresAt` is reached but polling is still non-final: show "We are still confirming this payment. Please check your M-Pesa messages and do not pay again yet." Stop UI polling, preserve `paymentId`, and offer a later status check/retry. Do not display a payment as successful unless status is `SUCCESS`.

If `final` is true, use `status` rather than HTTP success to decide the result.

## Friendly messages

| Status | Suggested UI text |
|---|---|
| `INITIATING` | "Starting M-Pesa payment..." |
| `PENDING` | "Check your phone and enter your M-Pesa PIN." |
| `PROCESSING` | "Confirming your M-Pesa payment..." |
| `SUCCESS` | "Payment successful." |
| `FAILED` | Use `message`, or "Payment failed. Please try again." |
| `CANCELLED` | "Payment cancelled. You can try again." |
| `TIMEOUT` | "The M-Pesa prompt expired. Please try again." |

## Edge cases

- User closes/reloads the page: store `paymentId` with the pending transaction. On return, resume `GET /payments/:paymentId/status`.
- Double tap: send a stable `idempotencyKey` (and preferably the same `x-payassure-idempotency-key` header) on every attempt. The backend returns the existing job/payment for the same key.
- Polling network error: continue retrying with backoff (for example 2, 3, 5 seconds), do not mark the payment failed, and show a transient "Checking payment..." state.
- Expired payment: stop automatic rapid polling at `expiresAt`, preserve `paymentId`, and check again after backend reconciliation. Do not create a second payment unless the user deliberately retries.

## Form state machine

| State | UI | Pay button | Cancel/retry |
|---|---|---|---|
| Idle | Awaiting details | Enabled | N/A |
| `INITIATING` | "Starting M-Pesa payment..." | Disabled | Disabled |
| `PENDING` | "Check your phone..." | Disabled | Cancel only if supported locally |
| `PROCESSING` | "Confirming..." | Disabled | Disabled |
| `SUCCESS` | "Payment successful." | Disabled | Retry disabled |
| `FAILED` | Show `message` | Enabled | Retry enabled |
| `CANCELLED` | "Payment cancelled." | Enabled | Retry enabled |
| `TIMEOUT` | "Prompt expired." | Enabled | Retry enabled |

## React/Next.js polling example

```tsx
import { useEffect, useState } from 'react';

export function usePaymentStatus(paymentId: string | null, accessToken: string) {
  const [status, setStatus] = useState<any>(null);

  useEffect(() => {
    if (!paymentId) return;
    let stopped = false;
    const started = Date.now();

    async function poll() {
      if (stopped || Date.now() - started >= 5 * 60 * 1000) return;
      try {
        const response = await fetch(
          `${process.env.NEXT_PUBLIC_API_BASE_URL}/payments/${paymentId}/status`,
          { headers: { Authorization: `Bearer ${accessToken}` } },
        );
        if (!response.ok) throw new Error('Status request failed');
        const next = await response.json();
        setStatus(next);
        if (!next.final && !stopped) window.setTimeout(poll, 2500);
      } catch {
        if (!stopped) window.setTimeout(poll, 3000);
      }
    }

    void poll();
    return () => {
      stopped = true;
    };
  }, [paymentId, accessToken]);

  return status;
}
```

## Environment and CORS

Backend variables include:

- `APP_PORT` or `PORT` (default 3015)
- `CORS_ORIGIN` comma-separated frontend origins, for example `http://localhost:3001,https://app.example.com`
- `MPESA_ENVIRONMENT` (`sandbox` or `production`)
- `MPESA_CONSUMER_KEY`, `MPESA_CONSUMER_SECRET`
- `MPESA_SHORTCODE`, `MPESA_PASSKEY`
- `MPESA_CALLBACK_URL` public backend base URL
- optional `MPESA_CALLBACK_SIGNATURE`

Set frontend `NEXT_PUBLIC_API_BASE_URL` to the backend origin, for example `http://localhost:3015` locally. CORS must include the exact frontend origin (scheme and port).

## Frontend assumptions to avoid

- Do not assume `PENDING` means the PIN was entered.
- Do not assume `PROCESSING` means the PIN was entered.
- Do not treat HTTP 200 as payment success.
- Do not treat polling timeout as backend `TIMEOUT`; it may be a frontend/network limit.
- Daraja callback timing is asynchronous and can be lost or late; reconciliation exists for this reason.
