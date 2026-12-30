# Tractor Driver Management

The tractor owner manages drivers through `/owners/{ownerId}/drivers`.
A valid bearer token with the `TRACTOR_OWNER` role is required, and the owner must match
the authenticated owner party.

## Register a driver

```http
POST /owners/{ownerId}/drivers
Authorization: Bearer <access-token>
Content-Type: application/json

{
  "name": "New Driver",
  "phone": "254700000041",
  "email": "new.driver@example.com",
  "payoutNumber": "254700000041",
  "nationalId": "NEW-DL-ID",
  "licenceNumber": "NEW-DL-NUMBER"
}
```

The driver is registered as active and linked to the owner but is not assigned to a
tractor. `payoutNumber` is recommended; `mpesaPayoutNumber` is also accepted.
`email` is required. The API creates the driver's account, sets `mustChangePassword`
to `true`, and emails a 6-digit one-time first-login token.

Phone inputs accept `0732000000`, `+254732000000`, `254732000000`, or a 9-digit
number beginning with `7` or `1`. They are normalized and stored as `254XXXXXXXXX`.

The first login request uses:

```json
{
  "email": "new.driver@example.com",
  "password": "123456"
}
```

The login endpoint accepts the emailed token in place of a password only once and
returns `mustChangePassword: true`. The driver must then call:

```http
POST /auth/change-password
Authorization: Bearer <access-token>
Content-Type: application/json

{
  "currentPassword": "123456",
  "newPassword": "A-New-Strong-Password"
}
```

After the password is changed, the driver must log in again with the new password.
Expired or already-used first-login tokens are rejected.

## List assigned and unassigned drivers

```http
GET /owners/{ownerId}/drivers
Authorization: Bearer <access-token>
```

Unassigned drivers have `"tractorId": null`.

## Assign a tractor to a driver

```http
POST /owners/{ownerId}/drivers/{driverId}/tractors/{tractorId}
Authorization: Bearer <access-token>
```

The tractor and driver must both belong to the authenticated owner. The assignment is
active immediately and duplicate active assignments are rejected.

## Remove a tractor from a driver

```http
DELETE /owners/{ownerId}/drivers/{driverId}/tractors/{tractorId}
Authorization: Bearer <access-token>
```

This ends the active assignment. It does not delete the driver or tractor.

## Edit a driver

```http
PATCH /owners/{ownerId}/drivers/{driverId}
Authorization: Bearer <access-token>
Content-Type: application/json

{
  "name": "Updated Driver Name",
  "phone": "254700000041",
  "nationalId": "NEW-DL-ID",
  "licenceNumber": "NEW-DL-NUMBER",
  "payoutNumber": "254700000041"
}
```

All fields are optional. Omit fields that should remain unchanged.

## Disable or enable a driver

```http
PATCH /owners/{ownerId}/drivers/{driverId}/status
Authorization: Bearer <access-token>
Content-Type: application/json

{
  "status": "SUSPENDED"
}
```

Use `"status": "SUSPENDED"` to disable the driver or `"status": "ACTIVE"` to enable it.

When suspended:

- Existing JWT access tokens are rejected by protected API endpoints.
- Refresh-token exchange is rejected.
- Login is not granted to the driver account.
- Job creation is rejected with `Driver is disabled`.
- Existing assignments and job history remain available for audit.

## Delete a driver

```http
DELETE /owners/{ownerId}/drivers/{driverId}
Authorization: Bearer <access-token>
```

A driver can be permanently deleted only when there is no job history. Deleting the
driver removes the owner's assignments. If the driver has ever created jobs, the endpoint
returns `409 Conflict`; disable the driver instead.

## Driver response fields

```json
{
  "id": "party_driver_new",
  "ownerId": "party_owner_seed_1",
  "name": "New Driver",
  "phone": "254700000041",
  "nationalId": "NEW-DL-ID",
  "licenceNumber": "NEW-DL-NUMBER",
  "payoutNumber": "254700000041",
  "tractorId": null,
  "active": true,
  "mustChangePassword": false
}
```

## Error responses

- `401 Unauthorized`: Missing or invalid bearer token.
- `403 Forbidden`: The authenticated account is not the tractor owner or the driver is disabled.
- `404 Not Found`: The owner, driver, tractor, or active assignment does not exist.
- `409 Conflict`: Duplicate registration, assignment, or deletion blocked by job history.
