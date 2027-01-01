# Account Registration

## Endpoint

`POST /auth/register`

This public endpoint creates an unlinked user account. Authentication is not
required. New accounts receive the `USER` account role and are not linked to a
SACCO, tractor owner, or driver Party.

## Request

Required fields:

| Field | Type | Description |
|---|---|---|
| `username` | string | Unique account username. |
| `email` | string | Unique account email address. Trimmed and stored in lowercase. |
| `password` | string | Account password. Stored as a bcrypt hash. |

Optional fields:

| Field | Type | Description |
|---|---|---|
| `payoutNumber` | string | Kenyan phone number to use as the payout number. Normalized before storage. |

Example:

```json
{
  "username": "new-farmer",
  "email": "farmer@example.com",
  "password": "StrongPass123!",
  "payoutNumber": "254700000001"
}
```

## Responses

### `201 Created`

Returns the new account's public details. Passwords and password hashes are
never returned.

```json
{
  "id": "clx123...",
  "username": "new-farmer",
  "email": "farmer@example.com",
  "role": "USER",
  "payoutNumber": "254700000001"
}
```

### `409 Conflict`

The email or username is already registered. Email comparisons use the trimmed,
lowercase email value.

```json
{
  "errorCode": "EMAIL_ALREADY_REGISTERED",
  "message": "An account with this email already exists."
}
```

For a duplicate username, the response uses `USERNAME_ALREADY_REGISTERED` and
the message `An account with this username already exists.`

### `400 Bad Request`

An invalid payout number is rejected with a bad-request response.

## Related documentation

See the [Authentication section in the API guide](API.md#authentication) for
login, password reset, and token details.
