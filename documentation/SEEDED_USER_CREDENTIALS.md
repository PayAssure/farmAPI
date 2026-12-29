# Seeded user credentials

These development-only accounts are created by [`prisma/seed.ts`](../prisma/seed.ts). All five accounts use the `USER` account role; the linked Party record provides the business role and status.

| User ID | Username | Email | Password | Party ID | Party role | Party status |
|---|---|---|---|---|---|---|
| `user_sacco_seed` | `demo-sacco` | `sacco@payassure.farm` | `SaccoPass123!` | `party_sacco_seed` | SACCO | ACTIVE / APPROVED |
| `user_owner_seed` | `demo-owner` | `owner@payassure.farm` | `OwnerPass123!` | `party_owner_seed_1` | TRACTOR_OWNER | ACTIVE / APPROVED |
| `user_owner_pending_seed` | `pending-owner` | `pending-owner@payassure.farm` | `PendingOwner123!` | `party_owner_seed_2` | TRACTOR_OWNER | PENDING / PENDING |
| `user_driver_seed_1` | `demo-driver-1` | `driver1@payassure.farm` | `DriverPass123!` | `party_driver_seed_1` | DRIVER | ACTIVE / APPROVED |
| `user_driver_seed_2` | `demo-driver-2` | `driver2@payassure.farm` | `DriverPass123!` | `party_driver_seed_2` | DRIVER | ACTIVE / APPROVED |

## Log in

Send the email and password to `POST /auth/login`:

```json
{
  "email": "sacco@payassure.farm",
  "password": "SaccoPass123!"
}
```

A successful response contains an `accessToken`. In Swagger UI, select **Authorize** and enter that token to call the protected Jobs, Parties and Admin endpoints.

The enriched login response includes the linked Party role/status, a 600-second access-token lifetime, a 1800-second refresh-token lifetime and `mustChangePassword: false` for these demo accounts. The seed includes five completed jobs (three for driver 1, two for driver 2) plus one awaiting-payment job from the previous UTC month, so current-month dashboard totals remain based on the five completed jobs.

## Seed behavior

Run `npm run prisma:seed` after applying migrations. The seed checks for existing demo user IDs, usernames, emails and Party links before making any changes. If any are present, it stops the seed run to preserve existing users. Resetting the database removes all existing data; only do this in a disposable development environment.

Do not use these credentials in production. Remove or rotate them before deploying any environment that is accessible outside development.
