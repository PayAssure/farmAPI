# Docker Deployment and Operations

The Compose stack runs the production API image and PostgreSQL. The database is kept on
the private Compose network and its data is stored in the `postgres_data` named volume.
The API image is built in multiple stages, installs production dependencies in the final
image, and runs as the non-root `node` user. `.dockerignore` excludes local dependencies,
build output and environment secrets from the build context.

## Configure

Create a local environment file from the template:

```sh
cp .env.example .env
```

Set unique values for `POSTGRES_PASSWORD`, `JWT_SECRET`, and `PAYMENT_WEBHOOK_SECRET`
before exposing the service. The template's database password and placeholder secrets
are for local development only.

Compose uses `POSTGRES_DB`, `POSTGRES_USER`, and `POSTGRES_PASSWORD` to configure the
database, and builds the API's internal `DATABASE_URL` using the Compose hostname `db`.
The `DATABASE_URL` in `.env.example` uses `localhost` for running the API directly on
the host; Compose overrides it for the container. Choose a URL-safe database password
(letters, digits, `_` and `-`) because Compose inserts it into the connection URL.

`APP_PORT` is the port inside the API container (default `3015`). `HOST_PORT` controls
the host port published by Compose (also `3015` by default). Keep application secrets,
M-Pesa credentials, and email configuration in `.env`; do not commit `.env`.

## Start the stack

```sh
docker compose up --build -d
docker compose ps
docker compose logs -f api
```

Compose waits for PostgreSQL's health check before starting the API. The API startup
script applies pending Prisma migrations, then starts the server. API health is checked
through `/api-json`; the Swagger UI is at `http://localhost:3015/api` by default.

To validate Compose configuration without starting containers:

```sh
docker compose config --quiet
```

## Demo seed data

Seeding is not automatic, so deployments do not receive demo users unexpectedly. For
an empty development database, run:

```sh
docker compose exec api npm run prisma:seed
```

The seed command aborts if its demo accounts or linked parties already exist. Do not run
it against production data.

## Upgrade and stop

After changing application code or dependencies, rebuild and recreate the API:

```sh
docker compose up --build -d api
docker compose logs -f api
```

The API runs migrations at startup. The database volume is retained when stopping the
stack:

```sh
docker compose down
```

**Do not use `docker compose down --volumes` unless you intend to permanently delete the
database volume and all data stored in it.**

## Backup and restore

For the template credentials, create a plain SQL backup with:

```sh
docker compose exec -T db pg_dump -U payassure farmapi > farmapi-backup.sql
```

Replace the user and database names if you changed `POSTGRES_USER` or `POSTGRES_DB`.
Restore into a separately prepared database with `psql`; verify the backup before
removing or replacing a database volume.

## Troubleshooting

- Check `docker compose ps` for the database and API health states.
- Inspect startup and migration errors with `docker compose logs db api`.
- If the API cannot connect to PostgreSQL, verify all three `POSTGRES_*` settings in
  `.env` and restart the stack after correcting them.
- If the API is unhealthy, check its logs and confirm that `/api-json` returns HTTP 200
  from the published host port.
