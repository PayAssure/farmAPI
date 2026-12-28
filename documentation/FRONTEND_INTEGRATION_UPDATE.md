# Frontend integration update

The Farm API now provides the authentication context and database-backed list and dashboard endpoints needed by the Farm App. Use the API base URL configured for the current environment; local development defaults to `http://localhost:3015`.

## Authentication

`POST /auth/login` accepts `{ "email": "...", "password": "..." }` and returns HTTP `200`:

```json
{
  "accessToken": "<JWT>",
  "expiresIn": 3600,
  "mustChangePassword": false,
  "user": {
    "id": "<user-id>",
    "name": "<display-name>",
    "role": "SACCO",
    "status": "ACTIVE",
    "partyId": "<party-id>",
    "ownerStatus": null,
    "home": "sacco"
  }
}
```

`user.role` is the linked Party role where available (`SACCO`, `TRACTOR_OWNER`, or `DRIVER`). `home` is `sacco`, `owner`, `driver`, `pending`, or `not_allowed`. Send the token as `Authorization: Bearer <accessToken>` to protected endpoints. Seeded development credentials and stable Party IDs are listed in [SEEDED_USER_CREDENTIALS.md](./SEEDED_USER_CREDENTIALS.md).

### Forgot password, reset password, logout, and password change

| Endpoint | Request | Behavior |
|---|---|---|
| `POST /auth/forgot-password` | `{ "email": "user@example.com" }` | Emails a six-digit OTP when the active account exists. Always returns the same generic `200` response for existing and unknown accounts. |
| `POST /auth/reset-password` | `{ "email": "...", "otp": "123456", "newPassword": "..." }` | Resets the password with a valid OTP; no Bearer token is required. |
| `POST /auth/logout` | Bearer token | Revokes all active access tokens for this account. Clear the stored token; the response is `{ "message": "Logged out successfully" }`. |
| `POST /auth/change-password` | Bearer token and `{ "currentPassword": "...", "newPassword": "..." }` | Changes the password and revokes all active access tokens. The new password must be at least 8 characters and differ from the current password. Sign in again with the new password. |

The OTP is valid for 10 minutes, single-use, and limited to five failed attempts. A new OTP can be requested once per minute and invalidates the previous code. `newPassword` must be at least 8 characters. After a successful reset, sign in with the new password; all previous access tokens are revoked. An invalid/expired OTP, incorrect current password, or revoked token returns `401`; a too-short or unchanged password returns `400`.

Password-reset email requires SMTP configuration (`SMTP_HOST`, `SMTP_PORT`, and `EMAIL_FROM`; optionally `SMTP_SECURE`, `SMTP_USER`, and `SMTP_PASSWORD`). If email is unconfigured or delivery fails, the endpoint returns `503`.

## New list and dashboard endpoints

| Role | Endpoint | Purpose |
|---|---|---|
| SACCO | `GET /saccos/{saccoId}/farmers?search={optional}` | Active farmers linked to the SACCO |
| SACCO | `GET /saccos/{saccoId}/owners` | Owners and their approval statuses |
| SACCO | `GET /saccos/{saccoId}/jobs?date={YYYY-MM-DD}&status={optional}` | SACCO jobs; date is a UTC calendar date |
| SACCO | `GET /saccos/{saccoId}/dashboard` | Farmers, owner, job, and earnings totals |
| Tractor owner | `GET /owners/{ownerId}/tractors` | Owner's tractors |
| Tractor owner | `GET /owners/{ownerId}/drivers` | Drivers with active assignments |
| Tractor owner | `GET /owners/{ownerId}/jobs?tractorId={optional}&driverId={optional}&date={optional}&status={optional}` | Owner's jobs with optional filters |
| Tractor owner | `GET /owners/{ownerId}/dashboard` | Tractor, driver, job, and earnings totals |
| Driver | `GET /drivers/{driverId}/farmers?search={optional}` | Active farmers linked to the driver's SACCO |
| Driver | `GET /drivers/{driverId}/tractors` | Active tractors currently assigned to the driver |
| Driver | `GET /jobs/driver/{driverId}?date={YYYY-MM-DD}` | Existing route; driver's jobs for the UTC day |

All routes require a valid token, the matching role, and the Party ID associated with that token. A mismatched Party ID returns `404`; a role mismatch returns `403`.

## Response details

- List routes return JSON arrays. Farmer records include `id`, `saccoId`, `name`, `phone`, `location`, `nationalId`, and `active`.
- SACCO and tractor-owner job records include the existing job fields, including `farmerName`, `total`, `totalAmount`, `split`, and UTC `createdAt`.
- Money values are whole Kenyan shillings. Dashboard earnings sum the relevant party's recorded split for successful payments, not the job's full total.
- Dashboard job counts and earnings cover the current UTC month.

The seeded local UAT data currently yields:

```json
{
  "saccoDashboard": {
    "farmers": 5,
    "approvedOwners": 1,
    "pendingOwners": 1,
    "jobsThisMonth": 5,
    "earningsThisMonth": 1500
  },
  "ownerDashboard": {
    "tractors": 2,
    "drivers": 2,
    "jobsThisMonth": 5,
    "earningsThisMonth": 46500
  }
}
```

## Empty and error states

- Render `0` only for a successful dashboard response containing zero; render an empty-state message for a successful empty list (`[]`).
- Do not replace `500` or `501` responses with mock values. Show `Unavailable` for `501` or a documented integration gap.
- `401` means the token is missing or invalid; `403` means the role is not permitted; `404` means the requested Party/resource is unavailable to that account.
- API errors use `{ "statusCode": number, "message": string, "error": string }`.
