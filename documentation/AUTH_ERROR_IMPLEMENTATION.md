# Authentication Error Implementation

## Login

`POST /auth/login`

Email values are trimmed and converted to lowercase before lookup.

Successful response:

```json
{
  "accessToken": "<jwt>",
  "refreshToken": "<jwt>",
  "expiresIn": 600,
  "refreshExpiresIn": 1800,
  "mustChangePassword": false,
  "user": {}
}
```

## Invalid email

Status: `401 Unauthorized`

```json
{
  "errorCode": "INVALID_EMAIL",
  "message": "Email address is invalid or not registered."
}
```

Frontend behavior: show the message next to the email field or a clear form error.

## Wrong password

Status: `401 Unauthorized`

```json
{
  "errorCode": "WRONG_PASSWORD",
  "message": "Password is incorrect."
}
```

Frontend behavior: show the message next to the password field and do not clear unrelated form data.

## Inactive account

Status: `403 Forbidden`

```json
{
  "errorCode": "ACCOUNT_INACTIVE",
  "message": "Account is inactive."
}
```

## Protected endpoints

Missing bearer token:

Status: `401 Unauthorized`

```json
{
  "errorCode": "AUTH_TOKEN_REQUIRED",
  "message": "Authorization bearer access token is required."
}
```

Invalid, expired, or revoked bearer token:

Status: `401 Unauthorized`

```json
{
  "errorCode": "INVALID_OR_EXPIRED_ACCESS_TOKEN",
  "message": "Access token is invalid, expired, or revoked."
}
```

The frontend should treat `AUTH_TOKEN_REQUIRED` and `INVALID_OR_EXPIRED_ACCESS_TOKEN` as authentication failures, clear the expired access token/refresh as appropriate, and return the user to login.

## Frontend handling

```ts
type AuthError = {
  errorCode?: 'INVALID_EMAIL' | 'WRONG_PASSWORD' |
    'ACCOUNT_INACTIVE' | 'AUTH_TOKEN_REQUIRED' |
    'INVALID_OR_EXPIRED_ACCESS_TOKEN';
  message?: string;
};

async function handleAuthResponse(response: Response) {
  if (response.ok) return response.json();
  const body = await response.json() as AuthError;
  throw new Error(body.message || 'Authentication failed');
}
```

Use `errorCode` for behavior and `message` for display. Do not report invalid credentials as a generic `401`.

## Seeded login accounts

The following accounts are covered by login tests:

| Email | Password |
|---|---|
| `sacco@payassure.farm` | `SaccoPass123!` |
| `owner@payassure.farm` | `OwnerPass123!` |
| `pending-owner@payassure.farm` | `PendingOwner123!` |
| `driver1@payassure.farm` | `DriverPass123!` |
| `driver2@payassure.farm` | `DriverPass123!` |
