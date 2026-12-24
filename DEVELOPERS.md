# Notes for development

## Components

There are 4 pieces

- Server
- Web app
- CLI
- Data

  - Speaking of the last bit - _where_ and _how_ do I get me some data?

    That's another story. Short answer: scripts and manual slogging. Long answer will come when people start to want it.

# Running

## Requirements for local development or running

- Java 21
- Node 22.22.2+ or 24.15+ (npm)
- Python 3 (for `morsor-cli` only; stdlib only)

## Web app: How to run

The app always needs two things from the environment (e.g. `.envrc`, see [envrc-template](./envrc-template)):

- `MORSOR_DATABASE_URL`: the Postgres database (users, API tokens, dynamic troves, saved queries…), as a libpq URL: `postgresql://user:pass@host[:port]/db[?sslmode=require]`.
- `MORSOR_TROVE_SOURCE`: where troves come from: `s3://<bucket>` (see Option 2) or a file pattern such as `file:./fixtures/data/*.json` (the canned data).

In a terminal:
```
./run-dev.sh
```
It needs Docker and `MORSOR_TROVE_SOURCE`. It starts a development Postgres in Docker (`./dev-postgres.sh`: container `morsor-dev-pg` on `127.0.0.1:5436`, data in the volume `morsor-dev-pg18`), uses it as the database (any `MORSOR_DATABASE_URL` you have set is ignored), and runs `./gradlew bootRun`. It also starts the Vite dev server (`npm run dev` in `frontend/`): browse http://localhost:5173/ and frontend changes reload as you save them; the backend at :8080 serves the last `npm run build`. Flyway migrates it on startup and then seeds the user **dev / dev** (`dev/seed/`). To start over with an empty database: `docker rm -f morsor-dev-pg && docker volume rm morsor-dev-pg18`.

### Option 1. Using the canned data:

```
cd frontend && npm install && cd .. # Needed on the first run, or if dependencies change
MORSOR_TROVE_SOURCE='file:./fixtures/data/*.json' ./run-dev.sh
```

Then open http://localhost:5173/.

### Frontend tests

From the project root or from `frontend`:
```
cd frontend
npm run test
```
Watch mode (re-run on file changes): `npm run test:watch`. Run a single test file: `npm run test -- src/RequireAuth.test.jsx`.

**Lint and types:** `npm run lint` and `npm run typecheck`, also in `frontend`. Lint warnings mark known structural problems. Their number is capped (`--max-warnings` in `package.json`), so a new one fails; lower the cap when you fix some.

**Smoke tests:** `npm run test:smoke` in `frontend` runs the main flows (login, search, duplicates, uniques, editing) against the real server: in Chromium, on desktop and mobile, and as plain API requests. For one kind only, add `-- --project=api` (or `desktop`, `mobile`). It builds the app and starts it on port 18090 with the sample data and a throwaway Postgres in Docker, and removes both afterwards. The first time, download the browser: `npx playwright install chromium`.

**Tests with canned data:** To run frontend tests against the same data shape as the dev backend (e.g. Little Prince trove, "The Little Prince, in Ancient Greek"), use the fixture-based mocks. Fixtures live in `frontend/src/fixtures/` (troves, search response, health). In tests, call `mockFetchWithCannedData()` and stub `fetch` with it so requests return that data without starting the backend. See `App.cannedData.test.jsx` and `mockFetchWithCannedData.js`. Trove JSON for the backend lives in **`fixtures/data/`** at the repo root; run the app from the project root with `MORSOR_TROVE_SOURCE=file:./fixtures/data/*.json`.


## Option 2. You can use AWS S3 as a data store:

You'll have to put your trove data in place. See [DATA.md](./DATA.md) for some info in this. If you need help go ahead and contact me!

Once this is done, set your AWS credentials (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION`) and point the trove source at the bucket:
```
MORSOR_TROVE_SOURCE=s3://your-bucket ./run-dev.sh
```

See [envrc-template](./envrc-template) for a description of the configuration environment variables.

## Build Docker Image

1. Build docker image

Tag with morsor

```bash
docker build -t morsor .
```

Or, if you need a different architecture (which if you're on a Mac, you PROBABLY DO to deploy on a web host), maybe something like this:
```
docker build --platform linux/amd64 -t morsor .
```

This may not work because of "buildx / multi-platform issues" (sorry, no further details here).

A symptom of this would be your web host telling you that the architecture is incorrect. If this happens, AND the default builder supports multi-platform, you can use it:
```
docker buildx create --use --name multiarch  # only if needed
docker buildx build --platform linux/amd64 -t morsor --push .
```

_Note_: The image is a multi-stage build: Node builds the frontend, then Gradle builds the Spring Boot jar (with `-PskipFrontendBuild=true` so the pre-built static is used), and the final image runs only the JAR on Eclipse Temurin 21 JRE.

2. Test it

The image defaults `MORSOR_TROVE_SOURCE` to the canned data; it always needs a database:
```
docker run -p 8080:8080 -e MORSOR_DATABASE_URL='postgresql://user:pass@host:5432/db' morsor
```

# Production Mode

## Production-like mode

To use S3-backed troves, pass env vars:

```bash
docker run -p 8080:8080 \
  -e MORSOR_DATABASE_URL='postgresql://user:pass@host:5432/db?sslmode=require' \
  -e MORSOR_TROVE_SOURCE=s3://your-bucket \
  -e AWS_ACCESS_KEY_ID=... \
  -e AWS_SECRET_ACCESS_KEY=... \
  -e AWS_REGION=... \
  morsor
```

After you run the image, open [http://localhost:8080](http://localhost:8080).

# Deploying

## Deploying as a Docker image

Script that does everything:
```
./deploy/image.sh
```

## Deploying the Docker image to a container registry

The script `deploy/image.sh` builds the image, pushes it to a registry, tags the commit `release-v<version>` and pushes the tag, then pushes the branch. It refuses to run with uncommitted changes (unless `-f`) or when the upstream branch has commits not pulled here, and first runs the frontend lint and type check and the backend, frontend and smoke tests (unless `--skip-tests`), deploying nothing if one fails. At the end it prints how long each step took. This is the project's CI: there are no GitHub Actions. Keep Docker running for it: the smoke tests need it, and without it the PostgreSQL upgrade test is skipped. You can configure it with these environment variables (all prefixed with `MORSOR_`):

| Variable | Default | Description |
|----------|---------|-------------|
| `MORSOR_REGISTRY` | `cschuyle/morsor` | Image repository used for tagging and push (e.g. `myregistry.io/user/morsor`). |
| `MORSOR_VERSION` | deploy time (UTC) and commit, e.g. `2026-12-20_19.10.00_abc1234` | Image tag; also pushed as `latest`. |
| `MORSOR_ARCHITECTURE` | `linux/amd64` | Docker build platform (what Render runs). |

Example:

```bash
MORSOR_REGISTRY=myregistry.io/me/morsor MORSOR_VERSION=1.2.3 MORSOR_ARCHITECTURE=linux/amd64 ./deploy/image.sh
```

After that, you can deploy the image to a webhost which can host Docker images.

### Details

To just build and Push Docker Image all at once
```
docker buildx build --platform linux/amd64 -t artifact-repo-username/morsor:latest --push .
```

Or, tag then push:

```
docker tag morsor artifact-repo-username/morsor:latest
docker push artifact-repo-username/morsor:latest
```



# CLI (`morsor-cli`)

The project includes a **Python 3** command-line client (stdlib only; no `pip install`).

## Run from repo

```bash
./scripts/morsor-cli --help
# or:
python3 scripts/morsor-cli --help
```

## Install globally

Copy the script onto your `PATH` (it is a single Python 3 file):

```bash
cp scripts/morsor-cli /usr/local/bin/morsor-cli
chmod +x /usr/local/bin/morsor-cli
morsor-cli --help
```

## CLI Examples:

**List all the troves**

```
➜ ./scripts/morsor-cli troves
...
vinyl                                                                                         	98   	Vinyl
```

**Search the `vinyl` trove for anything by King Gizzard and the Lizard Mizard**
```
➜ ./scripts/morsor-cli search --trove=vinyl --query='King Gizzard'
9.14	vinyl	King Gizzard and the Lizard Wizard - Murder of the Universe
```

**Create an ephemeral trove in preapration for findin interesting things in a directory**
```
➜ ./scripts/morsor-cli local-trove /path/to/local/directory
troveId	local-568fbc8c-acc1-447a-9e3e-389bbf6a338f
name	/Volumes/cschuyle/Noncloud-Data/video/_Handbreakme
```

_Notice that the output contains the ID of the new ephemeral trove created by the command_

Use the ephemeral trove to find files/directories in my `/path/to/local/directory` which are in the existing troves `vinyl` or `CDs`
```
➜ ./scripts/morsor-cli dups -S 10000 --primaryTrove=local-e980f196-ae1c-4c82-9f9f-a3e5b8e06920 --compareTrove=vinyl --compare-trove=CDs -o json | jq -r '.rows[].primary.title'
```

# Misc Details

## Working with Postgres locally

### Install Python 3 and the bcrypt package (once)

```bash
pip install bcrypt   # or pip3 install bcrypt
```



### Database schema (Flyway)

Migrations live under `src/main/resources/db/migration/h2+postgres/` (one script set for PostgreSQL and the tests' H2), plus `db/migration/postgresql/` and `db/migration/h2/` for the few that differ by engine. Every table, constraint, index and sequence is prefixed `morsor_`, so the database can be shared with other apps; Flyway's history table is `morsor_flyway_schema_history` (on startup, a database still holding `flyway_schema_history` has it renamed before migrating).

- **New empty Postgres:** start the app on it; Flyway applies `db/migration/h2+postgres/V1__auth_baseline.sql` then `V2__saved_queries.sql` (and later versions) on startup.
- **Existing Postgres** that already has auth tables but no Flyway history table: `application.properties` sets `spring.flyway.baseline-on-migrate=true` and `spring.flyway.baseline-version=1` so the first run baselines at V1 (skips re-creating users/tokens) and applies **V2** if `saved_queries` is still missing.
- **Manual SQL** (without starting the app): run those two files in order in `psql` (see `src/main/resources/schema.sql`).

### Create a user (once)

Every database except `./run-dev.sh`'s (which has dev / dev) needs at least one user to sign in with:

```bash
python3 scripts/create-user.py
```

Paste the printed SQL into the database, e.g. `psql "$MORSOR_DATABASE_URL"`:

```
morsor=# INSERT INTO morsor_users (username, password_hash, enabled)
VALUES ('username', 'hashed-password', true);
INSERT 0 1
```

###  Run the app locally against the production database

```bash
./bootrun-proddb.sh
```

`MORSOR_DATABASE_URL` must name the production database (e.g. in `.envrc`). The script runs `./gradlew bootRun` on it with Flyway validate-only (`MORSOR_FLYWAY_VALIDATE_ONLY=true`: startup fails if this build has migrations prod lacks; it never migrates prod) and trove polling off (`MORSOR_POLL_ENABLED=false`). Sign in with a prod user. Edits made in the local app (dynamic troves, saved queries, etc.) are real prod writes.

`./pgsql-prod.sh` opens `psql` on `MORSOR_DATABASE_URL`; extra arguments go to `psql` (e.g. `./pgsql-prod.sh -c '\dt'`).


### Notes re: dev API token

Vite dev server (npm run dev, e.g. http://localhost:5173): sign in as usual, or skip sign-in by putting a real user's API token in `frontend/.env.local`:
`VITE_DEV_API_TOKEN=<token>` (e.g. from `morsor-cli login`, or the token `scripts/create-user.py` prints). It is sent only by the Vite dev server, never by a production build.


### Configuration

No Spring profiles are used at runtime (the tests use a `test` profile with an in-memory H2 database).

- `MORSOR_DATABASE_URL` (required): the Postgres database, `postgresql://user:pass@host[:port]/db[?sslmode=require]`, the same form `psql` and `pg_dump` take.
- `MORSOR_TROVE_SOURCE` (required): `s3://<bucket>` or a file pattern (`file:./fixtures/data/*.json`). S3 also needs `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION`.
- `MORSOR_FLYWAY_VALIDATE_ONLY` (default false): Flyway validates instead of migrating (set by `bootrun-proddb.sh`).
- `MORSOR_INCLUDE_TROVE_IDS` limits which troves are loaded. If not set, all troves are loaded except those listed in MORSOR_EXCLUDE_TROVE_IDS.
- `MORSOR_EXCLUDE_TROVE_IDS` excludes troves from loading, even if those troves are listed in `MORSOR_INCLUDE_TROVE_IDS`.

Search result cache ( See [envrc-template](./envrc-template) )
- `MORSOR_CACHE_TTL_MINUTES` (default 720 = 12 hours) 
- `MORSOR_CACHE_MAX_BYTES` (default 1073741824 = 1GB); when the cache is full, results are still returned but not cached and the UI shows a warning. 

Login session (See [envrc-template](./envrc-template))
- `MORSOR_SESSION_TIMEOUT` (default `12h`; Spring Boot duration such as `30m`, `12h`, `1d`)