# SACCO Owner Management

A SACCO can manage only tractor owners linked to its own SACCO party. All endpoints
require a Bearer access token for a SACCO account, and the `{saccoId}` must match the
authenticated SACCO.

## List linked owners

```http
GET /saccos/{saccoId}/owners
Authorization: Bearer <access-token>
```

The list includes pending, approved and rejected owners. The `status` field in each
response is the approval decision (`PENDING`, `APPROVED` or `REJECTED`); `accountStatus`
is the account state (`PENDING`, `ACTIVE` or `SUSPENDED`).

## Approve or reject an owner

```http
PATCH /saccos/{saccoId}/owners/{ownerId}/approval
Authorization: Bearer <access-token>
Content-Type: application/json

{
  "decision": "APPROVED"
}
```

Use `"decision": "APPROVED"` to accept a pending or rejected owner. Approval sets the
account state to `ACTIVE`. Use `"decision": "REJECTED"` to reject an owner; this also
sets the account state to `SUSPENDED`.

## Disable or enable an owner

```http
PATCH /saccos/{saccoId}/owners/{ownerId}/status
Authorization: Bearer <access-token>
Content-Type: application/json

{
  "status": "SUSPENDED"
}
```

Use `"status": "SUSPENDED"` to disable an owner. Use `"status": "ACTIVE"` to re-enable
an owner who is already approved. A pending or rejected owner cannot be enabled through
this endpoint; approve the owner first. Disabling does not change the approval decision.

## Delete an owner

```http
DELETE /saccos/{saccoId}/owners/{ownerId}
Authorization: Bearer <access-token>
```

Deletion is permanent and allowed only when the owner has no linked tractors, drivers or
other SACCO members, driver assignments, user account, payment split history or
payout-detail change requests. If any associated resource or history exists, the API
returns `409 Conflict`; disable the owner instead to preserve records and audit history.

Successful deletion returns:

```json
{
  "deleted": true,
  "id": "party_owner_123"
}
```

## Owner list response fields

```json
{
  "id": "party_owner_123",
  "saccoId": "party_sacco_123",
  "name": "Tractor Owner",
  "phone": "254700000001",
  "nationalId": null,
  "payoutNumber": "254700000001",
  "status": "APPROVED",
  "accountStatus": "ACTIVE"
}
```

The approval and status action endpoints return the updated Party record, including
`status` (`ACTIVE`, `PENDING` or `SUSPENDED`) and `approvalStatus`
(`APPROVED`, `PENDING` or `REJECTED`).

## Errors

- `400 Bad Request`: invalid decision/status, or trying to enable an unapproved owner.
- `401 Unauthorized`: missing or invalid bearer token.
- `403 Forbidden`: the authenticated account is not a SACCO.
- `404 Not Found`: SACCO or owner does not exist, or the owner is not linked to the SACCO.
- `409 Conflict`: the owner has associated resources or history and cannot be deleted.

The legacy `POST /parties/{ownerId}/approval` endpoint remains available for compatibility.
It now uses the same SACCO role and owner-link checks as the SACCO-scoped approval route.
