# PayAssure Farm API

PayAssure Farm API handles M-Pesa payment flows for tractor plowing jobs. A driver submits acres, the farmer receives an STK push, PayAssure receives the callback, and the paid amount is split across five parties.

- Base URL (local): `http://localhost:3015`
- Base URL (production): `https://api.payassure.co.ke`
- Swagger UI: `/api`
- Swagger JSON: `/api-json`
- Money format: whole Kenyan shillings as integers. Floating-point money is never used.
- Default plowing price: 3,500 KSh per acre.
- Default split: tractor owner 3,100, driver 200, sacco 100, aggregator 50, PayAssure 50.

## Payment flow

1. The driver app creates a job with its driver ID, tractor ID, farmer phone number and acres.
2. The API validates the owner, tractor, driver assignment, farmer and active rate card.
3. The API calculates `totalAmount = acres * pricePerAcre` and creates an idempotent payment.
4. The API sends an M-Pesa STK push to the farmer.
5. Safaricom calls the M-Pesa callback endpoint.
6. The API verifies the callback amount equals the job total.
7. If matched, PayAssure atomically records the payment, five allocations, ledger entries and durable payout instructions.
8. A PostgreSQL-backed worker dispatches M-Pesa B2C payouts to the owner, driver, SACCO, aggregator and PayAssure separately from the STK callback.
9. Aggregator and PayAssure payout numbers come from `AGGREGATOR_MPESA_NUMBER` and `PAYASSURE_MPESA_NUMBER`; positive rate-card shares are queued for external transfer.
10. Safaricom B2C result and timeout callbacks update each payout independently.

## Authentication

Protected application endpoints use Bearer JWT authentication.

```http
Authorization: Bearer <accessToken>
```

M-Pesa callback endpoints are public and do not verify backend callback signatures. Outbound Next.js payment webhooks are signed with `PAYMENT_WEBHOOK_SECRET`.

## Shared error format

```json
{
  "statusCode": 400,
  "message": "Acres must be a positive integer",
  "error": "Bad Request"
}
```

| Status | Meaning |
|---|---|
| `400` | Invalid body, invalid acres, owner/tractor/driver state mismatch, invalid approval decision or rate-card mismatch. |
| `401` | Invalid login credentials or a missing/invalid bearer token. |
| `403` | Invalid M-Pesa callback signature when callback signature validation is configured. |
| `404` | Party, tractor, farmer, job or payout change request was not found, or belongs to another user; ownership-safe lookups return 404. |
| `409` | Duplicate or conflicting resource state. |
| `500` | Database failure or M-Pesa gateway failure. |

Never return or log full phone numbers, M-Pesa payout numbers, JWT secrets or M-Pesa secrets in application logs.

# Authentication

The authentication API exposes public registration and login endpoints. Registered passwords are stored as bcrypt hashes. Users have an account-level role (`USER`, `ADMIN` or `SUPER_ADMIN`); a linked Party record carries the business role (`SACCO`, `TRACTOR_OWNER` or `DRIVER`).

## Seeded demo users

Run `npm run prisma:seed` after applying migrations. It creates the demo Party records and these linked users. The seed checks user IDs, usernames, emails and Party links before making any changes; if it finds any existing user for a demo account, it aborts the entire seed run to preserve existing user records.

| Party role | Email | Password | Account state |
|---|---|---|---|
| SACCO | `sacco@payassure.farm` | `SaccoPass123!` | active |
| TRACTOR_OWNER | `owner@payassure.farm` | `OwnerPass123!` | active/approved |
| TRACTOR_OWNER | `pending-owner@payassure.farm` | `PendingOwner123!` | pending |
| DRIVER | `driver1@payassure.farm` | `DriverPass123!` | active |
| DRIVER | `driver2@payassure.farm` | `DriverPass123!` | active |

All seeded users have the account role `USER` and are connected to the corresponding Party through `User.partyId`. The Party records carry the business role and owner/SACCO relationship. These credentials are for development only.
Full credentials and Party IDs: [Seeded user credentials](SEEDED_USER_CREDENTIALS.md).

## Register

`POST /auth/register` is public and creates an unlinked user account with the
`USER` account role. Email addresses are trimmed and stored in lowercase. The
optional `payoutNumber` is normalized as a Kenyan phone number.

Request:

```json
{
  "username": "new-farmer",
  "email": "farmer@example.com",
  "password": "StrongPass123!",
  "payoutNumber": "254700000001"
}
```

Success `201`:

```json
{
  "id": "clx123...",
  "username": "new-farmer",
  "email": "farmer@example.com",
  "role": "USER"
}
```

Error `409 Conflict`: `EMAIL_ALREADY_REGISTERED` or
`USERNAME_ALREADY_REGISTERED` when the email or username is already in use.
See the [account registration guide](ACCOUNT_REGISTRATION.md) for request and
response details.

## Login

`POST /auth/login` is public. On success, it returns a signed JWT.

Request:

```json
{
  "email": "sacco@payassure.farm",
  "password": "SaccoPass123!"
}
```

Success `200`:

```json
{
  "accessToken": "<JWT>",
  "expiresIn": 3600,
  "mustChangePassword": false,
  "user": {
    "id": "user_sacco_seed",
    "name": "Demo Sacco",
    "role": "SACCO",
    "status": "ACTIVE",
    "partyId": "party_sacco_seed",
    "ownerStatus": null,
    "home": "sacco"
  }
}
```

The `user.role` is the linked Party role where one exists; `User.role` remains the account permission role. Invalid credentials return `401 Unauthorized`; inactive accounts return `403 Forbidden`.

## Forgot password

Configure `SMTP_HOST`, `SMTP_PORT`, and `EMAIL_FROM` to enable password reset email. `SMTP_SECURE` defaults to false; set it to `true` for TLS. `SMTP_USER` and `SMTP_PASSWORD` are optional, but must both be supplied when SMTP authentication is required. The app continues to start without SMTP configuration, but password reset requests return `503 Service Unavailable` until mail is configured.

`POST /auth/forgot-password` is public and accepts an email:

```json
{
  "email": "user@example.com"
}
```

Success `200`:

```json
{
  "message": "If the account exists, a password reset code has been sent."
}
```

The same success response is returned for unknown or inactive accounts to avoid exposing account existence. A cryptographically generated six-digit OTP is emailed to active accounts, expires after 10 minutes, and is accepted once. Requests are limited to one OTP per account per minute; requesting a new OTP invalidates the previous one. After five incorrect OTP attempts, the code is invalidated. Delivery/configuration failures return `503`.

## Reset password

`POST /auth/reset-password` is public. It accepts the account email, six-digit OTP, and a new password of at least 8 characters:

```json
{
  "email": "user@example.com",
  "otp": "123456",
  "newPassword": "NewStrongPass123!"
}
```

Success `200`:

```json
{
  "message": "Password reset successfully. Please log in with your new password."
}
```

Invalid, expired, previously used, or exhausted OTPs return `401 Unauthorized` with a generic message. A successful reset hashes the new password, clears `mustChangePassword`, and revokes all active access tokens. Log in again with the new password.

## Logout

`POST /auth/logout` requires a Bearer access token and returns HTTP `200`:

```json
{
  "message": "Logged out successfully"
}
```

Logout revokes all active access tokens for the account, including tokens on other devices. Requests made with a revoked token return `401 Unauthorized`; log in again to continue.

## Change password

`POST /auth/change-password` requires a Bearer access token. The new password must contain at least 8 characters and must differ from the current password.

Request:

```json
{
  "currentPassword": "CurrentPass123!",
  "newPassword": "NewStrongPass123!"
}
```

Success `200`:

```json
{
  "message": "Password changed successfully. Please log in again."
}
```

The API verifies the current password, stores the new password as a bcrypt hash, clears `mustChangePassword`, and revokes all active access tokens. Log in again with the new password. An incorrect current password or revoked token returns `401`; a too-short or unchanged password returns `400`.

## Get the authenticated profile

`GET /auth/me` requires a Bearer access token and returns the account identity and linked SACCO, tractor owner or driver profile. Profile fields are read from the authenticated account and its linked Party; the request does not accept a Party ID.

Success `200`:

```json
{
  "id": "user_owner_seed",
  "username": "demo-owner",
  "email": "owner@payassure.farm",
  "name": "Demo Tractor Owner 1",
  "role": "TRACTOR_OWNER",
  "status": "ACTIVE",
  "partyId": "party_owner_seed_1",
  "ownerStatus": "APPROVED",
  "home": "owner",
  "phone": "254700000021",
  "nationalId": "SEED-OWNER-1",
  "payoutNumber": "254700000021",
  "mustChangePassword": false
}
```

`nationalId` is `null` when it has not been provided. `ownerStatus` is `null` for drivers and SACCOs. The response never includes password hashes or password-reset tokens.

Errors: `401` missing, invalid or revoked token; `403` account has no eligible Party role; `404` linked Party profile is unavailable or differs from the authenticated session.

## Using Bearer authentication

In Swagger UI, select **Authorize** and enter the login response's access token. The Profile, Jobs, Parties and Admin endpoints require `Authorization: Bearer <accessToken>`. Registration and login are public. M-Pesa callback endpoints are machine-to-machine and remain public; they use callback signature validation when configured.

# Jobs

## Create a job and prompt the farmer

`POST /jobs`

Creates a plowing job and launches M-Pesa STK push. Acres must be a positive integer. The tractor owner must be active and approved. The driver must be actively assigned to the tractor.

Request:

```json
{
  "driverId": "party_driver_1",
  "tractorId": "tractor_1",
  "farmerPhone": "254700000000",
  "acres": 3
}
```

Success `201`:

```json
{
  "jobId": "job_1",
  "total": 10500,
  "status": "AWAITING_PAYMENT"
}
```

Possible errors:

- `400` acres is not a positive integer.
- `400` tractor or owner is not approved.
- `400` driver is not assigned to the tractor.
- `400` farmer is not registered.
- `400` active plowing rate card is missing or invalid.
- `500` M-Pesa STK push failed.

The split for 3 acres is 9,300 owner, 600 driver, 300 sacco, 150 aggregator and 150 PayAssure. It must equal 10,500 exactly or the job fails.

## Get job status

`GET /jobs/{id}`

Returns the job, payment and split status records.

Path parameter:

| Field | Type | Required | Description |
|---|---|---|---|
| `id` | string | yes | Job ID |

Success `200`:

```json
{
  "id": "job_1",
  "driverId": "party_driver_1",
  "tractorId": "tractor_1",
  "farmerId": "farmer_1",
  "acres": 3,
  "totalAmount": 10500,
  "status": "SPLIT_COMPLETED",
  "payments": [
    {
      "id": "payment_1",
      "receiptNumber": "QAA0000000",
      "amount": 10500,
      "status": "SUCCESSFUL",
      "splits": [
        { "partyRole": "TRACTOR_OWNER", "amount": 9300, "payoutStatus": "SUBMITTED" },
        { "partyRole": "DRIVER", "amount": 600, "payoutStatus": "SUBMITTED" },
        { "partyRole": "SACCO", "amount": 300, "payoutStatus": "SUBMITTED" },
        { "partyRole": "AGGREGATOR", "amount": 150, "payoutStatus": "SUBMITTED" },
        { "partyRole": "PLATFORM", "amount": 150, "payoutStatus": "SUBMITTED" }
      ]
    }
  ]
}
```

Job statuses: `CREATED`, `AWAITING_PAYMENT`, `PAID`, `SPLIT_COMPLETED`, `FAILED`.

Error `404`: job not found.

## List driver jobs for a day

`GET /jobs/driver/{driverId}?date=2026-12-26`

Returns the driver's jobs for the UTC day selected by `date`. If omitted, the API uses the current day.

Success `200`:

```json
[
  {
    "id": "job_1",
    "acres": 3,
    "totalAmount": 10500,
    "status": "SPLIT_COMPLETED"
  }
]
```

Error `400`: invalid date format. Error `404`: no matching driver jobs may return an empty array.

# Parties

## List SACCOs

`GET /parties/saccos`

Lists existing SACCOs without requiring authentication. Each result contains only
the public `id` and `name` fields.

Success `200`:

```json
[
  {
    "id": "party_sacco_1",
    "name": "Example SACCO"
  }
]
```

## Register a tractor owner

`POST /parties/owners`

Creates a tractor owner party in `PENDING` approval state. A sacco must approve the owner before it can register tractors or drivers or receive payouts.

Request:

```json
{
  "name": "John Owner",
  "phone": "254700000001",
  "mpesaPayoutNumber": "254700000001"
}
```

Success `201`:

```json
{
  "id": "party_owner_1",
  "role": "TRACTOR_OWNER",
  "name": "John Owner",
  "status": "PENDING",
  "approvalStatus": "PENDING"
}
```

Errors: `400` missing fields or invalid payout number format, `409` duplicate owner, `500` database failure.

## Get party profile

`GET /parties/{id}`

Returns a party profile.

Success `200`:

```json
{
  "id": "party_owner_1",
  "role": "TRACTOR_OWNER",
  "name": "John Owner",
  "phone": "254700000001",
  "status": "ACTIVE",
  "approvalStatus": "APPROVED",
  "createdAt": "2026-12-26T10:00:00.000Z",
  "updatedAt": "2026-12-26T10:00:00.000Z"
}
```

Error `404`: party not found.

## Update party profile

`PATCH /parties/{id}`

Request:

```json
{
  "name": "John Owner",
  "phone": "254700000001"
}
```

Success `200`: updated party object.

Errors: `400` invalid values, `404` party not found, `500` database failure.

## Request payout detail change

`POST /parties/{id}/payout-change`

Creates a pending change and sends a six-digit verification code by SMS. The payout number does not change until confirmation.

Request:

```json
{
  "mpesaPayoutNumber": "254700000002"
}
```

Success `201`:

```json
{
  "requestId": "change_1",
  "status": "PENDING",
  "expiresAt": "2026-12-26T12:10:00.000Z"
}
```

Errors: `400` invalid payout number, `404` party not found, `500` SMS or database failure.

## Confirm payout detail change

`POST /parties/{id}/payout-change/confirm`

Verifies the SMS code before applying a payout number.

Request:

```json
{
  "requestId": "change_1",
  "code": "123456"
}
```

Success `200`:

```json
{
  "id": "change_1",
  "partyId": "party_owner_1",
  "status": "VERIFIED",
  "verifiedAt": "2026-12-26T12:05:00.000Z"
}
```

Errors: `400` invalid or expired code/request, `404` request not found, `500` database failure.

## Approve or reject a tractor owner

`POST /parties/{id}/approval`

A SACCO can use this compatibility endpoint only for an owner linked to the authenticated
SACCO. Prefer `PATCH /saccos/{saccoId}/owners/{ownerId}/approval`.

Request:

```json
{
  "decision": "APPROVED"
}
```

Allowed decisions: `APPROVED`, `REJECTED`.

Success `200`:

```json
{
  "id": "party_owner_1",
  "approvalStatus": "APPROVED",
  "status": "ACTIVE"
}
```

Errors: `400` invalid decision, `404` owner not found, `500` database failure.

## Register a tractor

`POST /parties/{id}/tractors`

The path ID is the approved tractor owner party ID.

Request:

```json
{
  "registration": "KDA 123A",
  "label": "Red tractor"
}
```

Success `201`:

```json
{
  "id": "tractor_1",
  "registration": "KDA 123A",
  "label": "Red tractor",
  "ownerPartyId": "party_owner_1",
  "status": "ACTIVE"
}
```

Errors: `400` missing registration or owner not approved, `404` owner not found, `409` duplicate registration, `500` database failure.

## Register a driver

`POST /parties/{id}/drivers`

The path ID identifies the owner. A registered driver belongs to exactly one tractor owner.

Request:

```json
{
  "name": "Peter Driver",
  "phone": "254700000003",
  "mpesaPayoutNumber": "254700000003"
}
```

Success `201`:

```json
{
  "id": "party_driver_1",
  "role": "DRIVER",
  "name": "Peter Driver",
  "status": "ACTIVE",
  "approvalStatus": "APPROVED"
}
```

Errors: `400` owner not approved or invalid payout details, `404` owner not found, `409` duplicate phone, `500` database failure.

## Assign a driver to a tractor

`POST /parties/tractors/{tractorId}/assignments`

Request:

```json
{
  "driverId": "party_driver_1",
  "ownerId": "party_owner_1"
}
```

Success `201`:

```json
{
  "id": "assignment_1",
  "tractorId": "tractor_1",
  "driverId": "party_driver_1",
  "ownerId": "party_owner_1",
  "activeFrom": "2026-12-26T12:00:00.000Z",
  "activeTo": null
}
```

Errors: `400` driver/tractor/owner mismatch or duplicate active assignment, `404` resource not found, `500` database failure.

## Unassign a driver

`DELETE /parties/assignments/{id}`

Sets `activeTo` to the current time and preserves assignment history.

Success `200`:

```json
{
  "id": "assignment_1",
  "activeTo": "2026-12-26T12:00:00.000Z"
}
```

Errors: `404` assignment not found, `409` assignment already ended, `500` database failure.

## Register a farmer

`POST /parties/farmers`

Links exactly one farmer to exactly one sacco.

Request:

```json
{
  "name": "Mary Farmer",
  "phone": "254700000004",
  "saccoId": "party_sacco_1"
}
```

Success `201`:

```json
{
  "id": "farmer_1",
  "name": "Mary Farmer",
  "phone": "254700000004",
  "saccoId": "party_sacco_1"
}
```

Errors: `400` invalid phone or sacco, `404` sacco not found, `409` farmer phone already registered, `500` database failure.

# Farm app integration endpoints

These endpoints require a bearer token whose linked Party role and ID match the route. A different Party ID returns `404`; the wrong Party role returns `403`. Query filters are applied to database records. Successful empty lists return `[]`; dashboard zeroes are computed from records, never substituted for an error.

## SACCO endpoints

| Endpoint | Behavior |
|---|---|
| `GET /saccos/{saccoId}/farmers?search={optional}&includeInactive=true` | Lists active farmers linked to the authenticated SACCO by default. Search matches name or phone; `includeInactive=true` includes disabled farmers. |
| `POST /saccos/{saccoId}/farmers` | Registers a farmer linked to the authenticated SACCO. |
| `PATCH /saccos/{saccoId}/farmers/{farmerId}` | Updates a farmer's name, phone, location or national ID. |
| `PATCH /saccos/{saccoId}/farmers/{farmerId}/status` | Enables or disables a farmer. |
| `DELETE /saccos/{saccoId}/farmers/{farmerId}` | Permanently deletes a farmer only if the farmer has no job history. |
| `GET /saccos/{saccoId}/owners` | Lists owners linked to the SACCO, including approval and account status. |
| `PATCH /saccos/{saccoId}/owners/{ownerId}/approval` | Approves or rejects a linked owner; approving a rejected owner accepts and reactivates them. |
| `PATCH /saccos/{saccoId}/owners/{ownerId}/status` | Disables an owner or re-enables an already-approved owner. |
| `DELETE /saccos/{saccoId}/owners/{ownerId}` | Deletes an owner only when no linked resources or history exist. |
| `GET /saccos/{saccoId}/jobs?date={YYYY-MM-DD}&status={optional}` | Lists the SACCO's jobs, with optional UTC day and job-status filters. |
| `GET /saccos/{saccoId}/dashboard` | Counts active farmers, approved/pending owners and jobs created in the current UTC month; sums recorded SACCO splits for successful payments. |

Farmer response:

```json
{
  "id": "farmer_seed_1",
  "saccoId": "party_sacco_seed",
  "name": "Demo Farmer 1",
  "phone": "254700000110",
  "location": "Nakuru",
  "nationalId": "SEED-FARMER-1",
  "active": true
}
```

Farmer registration, update, disable and deletion details: [SACCO farmer management](SACCO_FARMER_MANAGEMENT.md).
Owner approval, disable and deletion details: [SACCO owner management](SACCO_OWNER_MANAGEMENT.md).

Owner response uses `id`, `name`, `phone`, `nationalId`, `payoutNumber`, `saccoId` and `status` (`APPROVED`, `PENDING` or `REJECTED`).

Dashboard response:

```json
{
  "farmers": 5,
  "approvedOwners": 1,
  "pendingOwners": 1,
  "jobsThisMonth": 5,
  "earningsThisMonth": 1500
}
```

## Tractor-owner endpoints

| Endpoint | Behavior |
|---|---|
| `GET /owners/{ownerId}/tractors` | Lists the owner's tractors. Accessible by the tractor owner or a SACCO linked to that owner. |
| `GET /owners/{ownerId}/drivers` | Lists distinct drivers with active assignments for the owner. |
| `GET /owners/{ownerId}/jobs?tractorId={optional}&driverId={optional}&date={YYYY-MM-DD}&status={optional}` | Lists jobs for the owner's tractors with optional filters. |
| `GET /owners/{ownerId}/dashboard` | Counts active tractors, distinct active assigned drivers and current-UTC-month jobs; sums recorded tractor-owner splits for successful payments. |

Tractor responses use `id`, `ownerId`, `registrationPlate`, `make`, `model`, `year`, `nickname`, `notes` and `active`. Driver responses use `id`, `ownerId`, `name`, `phone`, `nationalId`, `licenceNumber`, `payoutNumber`, `tractorId`, `active` and `mustChangePassword`.

Owner dashboard response:

```json
{
  "tractors": 2,
  "drivers": 2,
  "jobsThisMonth": 5,
  "earningsThisMonth": 46500
}
```

## Driver endpoints

| Endpoint | Behavior |
|---|---|
| `GET /drivers/{driverId}/farmers?search={optional}` | Lists active farmers linked to the driver's SACCO, optionally searched by name or phone. |
| `GET /drivers/{driverId}/tractors` | Lists distinct active tractors currently assigned to the driver. |
| `GET /jobs/driver/{driverId}?date={YYYY-MM-DD}` | Lists that driver's jobs for the UTC day; this existing route returns the persisted job/payment/split data. |

SACCO and owner job-list responses include `id`, `farmerId`, `farmerName`, `saccoId`, `ownerId`, `driverId`, `tractorId`, `acres`, `status`, `total`, `totalAmount`, `split` and UTC `createdAt`. The split object contains whole-KSh totals for `tractorOwner`, `driver`, `sacco`, `aggregator` and `payAssure`.

# Payments

## M-Pesa STK callback

`POST /payments/callbacks/mpesa`

Safaricom calls this endpoint after STK push processing. The API acknowledges unknown checkout IDs without reprocessing. Successful callbacks require the callback amount to equal the stored job amount.

Callback request:

```json
{
  "Body": {
    "stkCallback": {
      "MerchantRequestID": "merchant_request_1",
      "CheckoutRequestID": "checkout_1",
      "ResultCode": 0,
      "ResultDesc": "The service request is processed successfully.",
      "CallbackMetadata": {
        "Item": [
          { "Name": "Amount", "Value": 10500 },
          { "Name": "MpesaReceiptNumber", "Value": "QAA0000000" },
          { "Name": "PhoneNumber", "Value": 254700000000 }
        ]
      }
    }
  }
}
```

Success matched `200`:

```json
{
  "success": true,
  "status": "SPLIT_COMPLETED"
}
```

Successful callback with unknown checkout ID:

```json
{
  "success": true,
  "acknowledged": true
}
```

Amount mismatch `200`:

```json
{
  "success": false,
  "status": "FAILED",
  "mismatch": true
}
```

Safaricom failure `200`:

```json
{
  "success": false,
  "status": "FAILED"
}
```

Errors: `403` invalid callback signature, `500` split mismatch or database/payout failure.

## M-Pesa B2C result callback

`POST /payments/callbacks/b2c-result/{splitId}`

Records success or failure for one split payout. Processing is idempotent.

Request:

```json
{
  "Result": {
    "ResultCode": 0,
    "ResultDesc": "The service request is processed successfully.",
    "ConversationID": "conv_1",
    "OriginatorConversationID": "origin_1"
  }
}
```

Success `200`:

```json
{
  "success": true,
  "acknowledged": true
}
```

A non-zero `ResultCode` records `payoutStatus: FAILED`. Unknown split IDs are acknowledged without creating a split.

Errors: `403` invalid callback signature, `500` database failure.

## M-Pesa B2C timeout callback

`POST /payments/callbacks/b2c-timeout/{splitId}`

Records an unresolved timeout result for the split. It does not infer success or failure and creates an open reconciliation discrepancy.

Request:

```json
{
  "Result": {
    "ResultCode": 2001,
    "ResultDesc": "Timeout",
    "ConversationID": "conv_1",
    "OriginatorConversationID": "origin_1"
  }
}
```

Success `200`:

```json
{
  "success": true,
  "acknowledged": true
}
```

Errors: `403` invalid callback signature, `500` database failure.

# Admin

## Get rate card

`GET /admin/rate-card/{serviceType}`

Returns the currently active rate card.

Example:

```json
{
  "id": "rate_1",
  "serviceType": "plowing",
  "pricePerAcre": 3500,
  "tractorOwnerPerAcre": 3100,
  "driverPerAcre": 200,
  "saccoPerAcre": 100,
  "aggregatorPerAcre": 50,
  "platformPerAcre": 50,
  "effectiveFrom": "2026-12-26T00:00:00.000Z",
  "effectiveTo": null
}
```

Errors: `404` no active rate card, `500` database failure.

## Update rate card

`PATCH /admin/rate-card/{serviceType}`

Closes the active rate card and creates a replacement. The five party amounts must add exactly to `pricePerAcre`.

Request:

```json
{
  "pricePerAcre": 3500,
  "tractorOwnerPerAcre": 3100,
  "driverPerAcre": 200,
  "saccoPerAcre": 100,
  "aggregatorPerAcre": 50,
  "platformPerAcre": 50
}
```

Success `200`: the newly created rate card.

Errors: `400` split values do not add exactly to the price, `400` any value is not an integer, `500` database failure.

## Update fixed-party settings

`PATCH /admin/fixed-parties/{id}`

The ID must be `aggregator` or `platform`.

Request:

```json
{
  "name": "Aggregator",
  "phone": "254700000005",
  "mpesaPayoutNumber": "254700000005"
}
```

Success `200`: updated fixed-party object.

Errors: `400` unknown fixed-party ID or invalid values, `404` setting not found, `500` database failure.

## List jobs and splits

`GET /admin/jobs?status=SPLIT_COMPLETED`

Returns all jobs and associated payments/splits. `status` is optional and supports `CREATED`, `AWAITING_PAYMENT`, `PAID`, `SPLIT_COMPLETED` and `FAILED`.

Success `200`:

```json
[
  {
    "id": "job_1",
    "acres": 3,
    "totalAmount": 10500,
    "status": "SPLIT_COMPLETED",
    "payments": [
      {
        "id": "payment_1",
        "amount": 10500,
        "status": "SUCCESSFUL",
        "splits": []
      }
    ]
  }
]
```

Errors: `400` invalid status filter, `500` database failure.

## Reconciliation

`GET /admin/reconciliation`

Provides collection totals, allocation totals, submitted and successful actual payout totals, payout-state counts and open reconciliation discrepancies.

Success `200`:

```json
{
  "mpesaReceipts": 1,
  "mpesaAmount": 10500,
  "ncbaDeposits": 1,
  "ncbaAmount": 10500,
  "allocations": 10500,
  "allocationMismatch": 0,
  "successfulPayoutAmount": 10200,
  "submittedPayoutAmount": 0,
  "payouts": 10200,
  "payoutStatusCounts": {
    "SUCCESSFUL": 3
  },
  "successfulWithoutAllocations": 0,
  "openDiscrepancies": []
}
```

Errors: `500` database failure.

# Idempotency and audit rules

- Every payment has an idempotency key based on the job.
- Every split has an idempotency key based on payment ID and party role.
- Jobs accept `X-PayAssure-Idempotency-Key` or an optional request `idempotencyKey`; repeated matching requests are acknowledged instead of duplicated.
- Every M-Pesa callback is safe to replay; checkout and callback event identifiers are checked before processing.
- STK callback amount mismatches preserve the original expected amount and separate `receivedAmount`.
- Payout callbacks update existing payout and split records rather than creating duplicate payouts.
- Payout state includes `PENDING`, `QUEUED`, `PROCESSING`, `SUBMITTED`, `SUCCESSFUL`, `FAILED`, `TIMEOUT` and `REQUIRES_REVIEW`.
- PostgreSQL payout workers claim queued instructions with a lease and recover abandoned work.
- A timeout remains unresolved and is never automatically converted to success or failure.
- Payout details are snapshotted on each split so old payments remain traceable after party profile changes.
- Payout detail changes require SMS verification and only take effect after verification.
- Failed payments and payouts are recorded; retry and recovery logic is not implemented.

# Environment variables

| Variable | Used for |
|---|---|
| `DATABASE_URL` | PostgreSQL Prisma connection |
| `JWT_SECRET` | JWT signing and verification |
| `NODE_ENV` | Runtime environment |
| `APP_PORT` / `PORT` | HTTP listener port |
| `CORS_ORIGIN` | Allowed browser origins |
| `MPESA_ENVIRONMENT` | Daraja sandbox or production |
| `MPESA_CONSUMER_KEY` | Daraja OAuth key |
| `MPESA_CONSUMER_SECRET` | Daraja OAuth secret |
| `MPESA_SHORTCODE` | M-Pesa paybill/shortcode |
| `MPESA_PARTYA` | M-Pesa party A |
| `MPESA_PASSKEY` | STK push password passkey |
| `MPESA_INITIATOR_NAME` | B2C initiator |
| `MPESA_INITIATOR_PASSWORD` | Plaintext B2C initiator password; RSA-encrypted at runtime before sending to Daraja |
| `MPESA_CALLBACK_URL` | Public callback base URL |
| `AGGREGATOR_PHONE` | Aggregator contact phone |
| `AGGREGATOR_MPESA_NUMBER` | Aggregator B2C payout number (overrides the stored fixed-party number) |
| `PAYASSURE_PHONE` | PayAssure contact phone |
| `PAYASSURE_MPESA_NUMBER` | PayAssure B2C payout number (overrides the stored fixed-party number) |
