# life-scribe Phase 0 Windows runbook

This runbook is the repeatable local path for the Phase 0 scope in `docs/PHASE0-CUSTOM-ACCEPTANCE.md`. It uses the existing `infra/compose.yaml`; it does not require a duplicated `phase0-scaffold/` directory.

## 1. Prerequisites

- Windows 10/11 with PowerShell.
- Node.js `>=22.18.0` and pnpm `10.23.0`.
- Docker Desktop with the Linux engine enabled.
- A clean working tree is recommended before recording a ledger result.

Check the toolchain:

```powershell
node --version
pnpm --version
docker version
docker compose version
```

The current machine keeps Docker's installation and data on separate paths. The canonical migrated root is `F:\Docker`; the Docker Desktop data VHDX is `F:\Docker\desktop-data\wsl\disk\docker_data.vhdx`. See `F:\Docker\MIGRATION.md` before changing Docker settings. Do not delete or move a VHDX as part of a routine test.

## 2. Install and static checks

From the repository root:

```powershell
pnpm install --frozen-lockfile
pnpm check:infra
pnpm lint
pnpm typecheck
pnpm format:check
```

The Phase 0 provider contract uses local mocks or loopback-compatible endpoints. Do not put production API keys in `.env`; copy `.env.example` to `.env` only when a local value is required.

## 3. Start local infrastructure

When PostgreSQL is available, apply the checked-in idempotent migration set before starting the API:

```powershell
$env:DATABASE_URL = 'postgresql://life:life_dev_only@127.0.0.1:5432/life_scribe'
pnpm db:migrate
```

For local file-repository development, reset only the workspace seed directory with:

```powershell
pnpm seed:reset
```

The reset command refuses to run when `DATABASE_URL` is set and never deletes Docker volumes.

Check Docker before starting services:

```powershell
docker info
pnpm check:infra:runtime
```

Start Postgres and Redis:

```powershell
pnpm infra:up
docker compose -f infra/compose.yaml ps
```

The host ports are configurable with `POSTGRES_HOST_PORT` and `REDIS_HOST_PORT`. The runtime checker uses `15432` and `16379` so it can run beside an existing local PostgreSQL/Redis installation; containers still communicate through the internal service names and ports.

Start the optional API/worker profile when runtime tests require it:

```powershell
docker compose -f infra/compose.yaml --profile app up -d
docker compose -f infra/compose.yaml ps
```

The API should then answer on `http://127.0.0.1:4000/health`. If MinIO compatibility is needed, use the `s3` profile:

```powershell
docker compose -f infra/compose.yaml --profile s3 up -d
```

Stop services without deleting named volumes:

```powershell
pnpm infra:down
```

Use `docker compose -f infra/compose.yaml down -v` only when deliberately resetting local data.

## 4. Windows simulated-device checks

Run the deterministic desktop checks first:

```powershell
pnpm test:desktop:storage
pnpm test:desktop:smoke
```

Build the Windows desktop artifact after smoke checks:

```powershell
pnpm build:desktop
```

Verify the current-user installer, `life-scribe://open` registration/launch, and uninstall cleanup:

```powershell
pnpm test:desktop:install
```

If the Tauri toolchain is unavailable, record `blocked` or `not_run` in `config/test-ledger.csv`; do not claim a Windows package was produced. macOS build evidence must come from a macOS runner and cannot be substituted by Windows output.

## 5. Unit, API and browser checks

The complete deterministic unit suite is:

```powershell
pnpm test
```

API server tests and browser tests require their own runtime setup:

```powershell
pnpm test:api
pnpm test:e2e
```

Use local mock/fixture providers for image, ASR and text calls. Keep the production-style budget warning/pause rules enabled; inject a fixture budget instead of disabling safety limits. Record each result in `config/test-ledger.csv` with `commit=uncommitted` until a Git commit exists.

## 6. Troubleshooting Docker on this machine

If `docker info` fails while Docker Desktop reports `starting`:

```powershell
docker desktop status
wsl -l -v
docker desktop logs | Select-Object -Last 200
```

Confirm that the configured Docker Desktop data location still resolves to `F:\Docker` and that the VHDX files exist. A missing engine pipe or WSL initialization timeout is a Docker Desktop/WSL runtime issue, not evidence that the project compose file points at the wrong data disk. Restart Docker Desktop only after saving diagnostic output; do not modify VHDX files.

## 7. Recording results

For every Phase 0 case, update `config/test-ledger.csv` with:

- the exact command;
- `passed`, `blocked`, or `not_run`;
- a short evidence string and timestamp;
- `uncommitted` until a real commit hash exists.

The ledger must distinguish “the check is implemented” from “the check ran successfully”. A passing unit test does not clear a Docker, Windows native, macOS, real-device, or production-provider blocker.
