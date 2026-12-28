# PayAssure Farm API Payment Orchestration Implementation Report

## Summary

The payment flow now separates STK callback confirmation, allocation persistence, durable payout instructions and external B2C dispatch. Financial state is recorded transactionally and callback and worker operations use database idempotency controls.

No existing API routes were removed.

## Database changes

Migration: `prisma/migrations/20261228030000_payment_orchestration/migration.sql`

Added or changed schema:

- `jobs.idempotencyKey`
- `payments.expectedAmount`
- `payments.receivedAmount`
- `PayoutStatus`: `PENDING`, `QUEUED`, `PROCESSING`, `SUBMITTED`, `SUCCESSFUL`, `FAILED`, `TIMEOUT`, `REQUIRES_REVIEW`
- `Payout`: durable payout instruction, provider references, worker lease, retry time and attempt count
- `PayoutAttempt`: immutable provider dispatch attempt history
- `CallbackEvent`: deduplicated STK and B2C callback events
- `LedgerEntry`: append-only collection, allocation and payout accounting records
- `ReconciliationDiscrepancy`: transaction-level discrepancy tracking
- `CallbackType` and `LedgerDirection` enums

The migration is additive and preserves existing job, payment, split and payout data.

## Payment lifecycle changes

### Job creation

`POST /jobs` now accepts:

- Header: `X-PayAssure-Idempotency-Key`
- Body field: `idempotencyKey`

A matching repeated request returns the existing job and payment instead of creating duplicates. Conflicting reuse of the same key returns `400`.

Job and payment records are created in one database transaction.

### STK callback

`POST /payments/callbacks/mpesa` now:

- Acknowledges unknown checkout IDs.
- Rejects malformed callbacks with a safe acknowledgment.
- Records STK callback events once using a unique database key.
- Keeps expected and received amounts separate.
- Marks amount mismatches without overwriting the original expected amount.
- Creates payment confirmation, splits, ledger entries and payout instructions in one transaction.
- Does not call Safaricom B2C endpoints inside STK callback processing.

### Split accounting

Tractor owner, driver and SACCO allocations create `QUEUED` payout instructions.

Aggregator and PayAssure allocations remain `PENDING`. They are represented as internal retained allocations and are not marked as successful external M-Pesa transfers.

## Payout worker

Added `PayoutWorkerService`.

It:

- Claims work in bounded batches.
- Uses PostgreSQL state and worker leases.
- Recovers abandoned `PROCESSING` payouts.
- Applies 30-second B2C HTTP timeout handling.
- Persists accepted Safaricom conversation references.
- Stores provider dispatch attempts.
- Retries recoverable network failures after 60 seconds.
- Moves missing payout details or provider-reference conflicts to `REQUIRES_REVIEW`.

No Redis or external queue dependency was added.

## B2C callback changes

### Result callback

`POST /payments/callbacks/b2c-result/{splitId}`

- Updates only the payout associated with the split.
- Records callback events once.
- Stores provider identifiers.
- Maps result code `0` to `SUCCESSFUL`.
- Maps non-zero result codes to `FAILED`.
- Ignores repeated terminal callbacks safely.

### Timeout callback

`POST /payments/callbacks/b2c-timeout/{splitId}`

- Records `TIMEOUT` instead of inferring success or failure.
- Adds an open reconciliation discrepancy.
- Does not retry automatically.
- Requires a manual or provider-reconciliation decision for final disposition.

The `MpesaService` B2C request now sends `QueueTimeOutURL` to the dedicated timeout route.

## Callback authentication

Callback verification remains optional when `MPESA_CALLBACK_SIGNATURE` is not configured.

When configured, it accepts:

- The existing static `x-payassure-signature` value.
- `sha256=<hex-digest>` using a SHA-256 digest of the JSON request body.

The static comparison is timing-safe. Production deployments should configure a secret.

## Ledger

Successful STK callbacks now append:

- Debit: `MPESA_CLEARING`
- Credit: `CUSTOMER_PAYMENT_LIABILITY`
- Per-split allocation entries: `PAYMENT_SETTLEMENT` or `INTERNAL_PARTY_HOLD`

Ledger entries are append-only. Existing entries are never edited or deleted.

## Reconciliation changes

`GET /admin/reconciliation` now includes:

- Collected M-Pesa amount
- Allocated amount
- Allocation mismatch
- Successful actual payout amount
- Submitted payout amount
- Payout status counts
- Successful payments without splits
- Up to 100 open discrepancy records

The existing `mpesaReceipts`, `mpesaAmount`, `ncbaDeposits`, `ncbaAmount` and `payouts` fields are preserved.

## Authorization changes

All `/admin/*` routes now require JWT authentication and account role `ADMIN` or `SUPER_ADMIN`.

This closes the prior gap where any authenticated account could access administrative endpoints.

## Tests

Added focused payment tests for:

- Three-acre integer split
- Single-acre integer split
- Amount mismatch preservation
- Timeout unresolved state
- Fixed-party internal allocation semantics

Existing authentication tests remain intact.

## Deployment considerations

Before deployment:

1. Apply the additive Prisma migration.
2. Run `npx prisma generate`.
3. Seed or migrate existing successful payments into the payout model if historical payout instructions are expected.
4. Configure `MPESA_CALLBACK_SIGNATURE` for production callbacks.
5. Configure a publicly reachable `MPESA_CALLBACK_URL`.
6. Deploy with at least one application worker process to poll the payout queue.
7. Monitor `REQUIRES_REVIEW`, `TIMEOUT`, queue age and reconciliation discrepancies.
