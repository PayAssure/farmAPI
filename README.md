# PayAssure Farm API

A NestJS and Prisma API for M-Pesa farm service payments. A driver submits acres, the farmer pays by M-Pesa, NCBA holds the funds, and PayAssure records the five-way split.

## Run

```sh
npm install
cp .env.example .env
npm run prisma:generate
npm run migrate:deploy
npm run prisma:seed
npm run dev
```

## Run with Docker Compose

Docker Compose starts the API and PostgreSQL, waits for PostgreSQL to become healthy,
and runs Prisma migrations before starting the API.

```sh
cp .env.example .env
# Set unique POSTGRES_PASSWORD, JWT_SECRET and PAYMENT_WEBHOOK_SECRET values in .env.
docker compose up --build -d
docker compose ps
docker compose logs -f api
```

The API is available at `http://localhost:3015/api` by default. Change `HOST_PORT` in
`.env` to select a different host port. The database is available only to containers on
the Compose network; its data persists in the `postgres_data` named volume.

See [Docker deployment and operations](documentation/DOCKER.md) for seeding, upgrades,
configuration and data-preservation details. Do not use the example passwords or
placeholder secrets in production.

Open the database in Prisma Studio:

```sh
npm run prisma:studio
```

Swagger UI: `http://localhost:3015/api`.
Full API reference: [documentation/API.md](documentation/API.md).
OpenAPI JSON: [documentation/openapi.json](documentation/openapi.json).
Refresh/access token behavior: [documentation/REFRESH_TOKEN_IMPLEMENTATION.md](documentation/REFRESH_TOKEN_IMPLEMENTATION.md).
Authentication error responses: [documentation/AUTH_ERROR_IMPLEMENTATION.md](documentation/AUTH_ERROR_IMPLEMENTATION.md).
Frontend webhook integration: [FRONTEND_INTEGRATION.md](FRONTEND_INTEGRATION.md).

## Required environment

```env
DATABASE_URL=postgresql://payassure:change-me@localhost:5432/farmapi
JWT_SECRET=replace-me
MPESA_ENVIRONMENT=sandbox
MPESA_CONSUMER_KEY=
MPESA_CONSUMER_SECRET=
MPESA_SHORTCODE=
MPESA_PARTYA=
MPESA_PASSKEY=
MPESA_INITIATOR_NAME=
# Plaintext initiator password; the API encrypts it with the certificate at runtime.
MPESA_INITIATOR_PASSWORD=
MPESA_CALLBACK_URL=https://api.example.com
AGGREGATOR_PHONE=
AGGREGATOR_MPESA_NUMBER=
PAYASSURE_PHONE=
PAYASSURE_MPESA_NUMBER=
CORS_ORIGIN=
```

The API reads `ProductionCertificate.cer` from its working directory. The
Docker image copies this public certificate into `/app`; replacing it requires
rebuilding and redeploying the image. The API does not validate certificate
dates; Safaricom may reject an obsolete certificate. The B2C encryption flow
does not use `privatekey.pem`.

Fixed-party and rate-card data can also be maintained through the Admin endpoints.

## Demo authentication accounts

The login implementation accepts email and password. Seeded accounts have the account role `USER`; their linked Party record provides the SACCO, TRACTOR_OWNER or DRIVER role.

| Party role | Email | Password | Account state |
|---|---|---|---|
| SACCO | `sacco@payassure.farm` | `SaccoPass123!` | active |
| TRACTOR_OWNER | `owner@payassure.farm` | `OwnerPass123!` | active/approved |
| TRACTOR_OWNER | `pending-owner@payassure.farm` | `PendingOwner123!` | pending |
| DRIVER | `driver1@payassure.farm` | `DriverPass123!` | active |
| DRIVER | `driver2@payassure.farm` | `DriverPass123!` | active |

The seed aborts before making changes if any demo user or its Party link already exists. Demo credentials are development-only and must be removed or rotated before production.
Full login credentials and linked Party details: [documentation/SEEDED_USER_CREDENTIALS.md](documentation/SEEDED_USER_CREDENTIALS.md).

## Tests

```sh
npm test
npm run build
npm run migrate:deploy
```

## Automatic recovery

The API container restarts automatically with Docker Compose's `restart: unless-stopped` policy when the container or Node process exits unexpectedly.

The production startup supervisor in `scripts/start-api.sh` also:

- retries Prisma migrations until the database issue is resolved;
- restarts the Node server five seconds after an unexpected exit;
- forwards shutdown signals to the running Node process.
# farmAPI
