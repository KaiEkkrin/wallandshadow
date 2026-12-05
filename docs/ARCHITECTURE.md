# Architecture: Wall & Shadow Self-Hosted Stack

Wall & Shadow runs on a self-hosted stack on Hetzner Cloud. This document describes the
current architecture and the key decisions behind it.

**Stack**: Hono + Node.js (TypeScript) · PostgreSQL · Hetzner Object Storage (S3) ·
Zitadel OIDC · Caddy · systemd-supervised Docker containers

---

## Architecture Decisions

| Concern                 | Decision                                                                                | Rationale                                                                                                          |
| ----------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Database                | PostgreSQL (self-managed on VPS)                                                        | Ubiquitous, excellent JSON support for change documents, CASCADE constraints handle recursive deletes              |
| HTTP API server         | Node.js + Hono (TypeScript)                                                             | Runtime-agnostic (portable to Bun/Deno/CF Workers); thin route handlers over a shared service layer               |
| Real-time transport     | WebSockets via `ws` library                                                             | Used for map change broadcast. Potential future use for ephemeral features — see @docs/EPHEMERAL_WS.md             |
| Object storage          | RustFS (local dev, CI) + Hetzner Object Storage (production)                            | S3-compatible; same client code in both environments. RustFS replaced MinIO, which stopped distributing binaries and images |
| Auth                    | Zitadel OIDC; server is an OIDC Relying Party only                                      | Avoids building token issuance, refresh, OAuth2 flows; provider handles Google federation and future passkeys      |
| Email/password accounts | Retained for migrated accounts and local dev; no new production signups                 | Existing users keep access; no email infrastructure needed (password reset via admin endpoint only)                |
| Static serving          | Caddy                                                                                   | Auto-HTTPS via Let's Encrypt; reverse-proxies `/api/*` and `/ws/*` to the Hono server                             |
| CI                      | GitHub Actions → GitHub Container Registry                                              | Free container registry                                                                     |
| Deployment              | systemd unit per environment running `docker run`; CI SSHes in to flip image tag and restart | Simple, portable; tens of seconds of downtime on restart is acceptable at current scale                      |
| Hosting                 | Hetzner Cloud VPS + Hetzner Object Storage                                              | Best EU value; S3-compatible storage; German company, GDPR-native                                                 |
| Analytics               | GoAccess static HTML report from Caddy access logs, served at `/stats` behind basic auth | No third-party processor, no cookies, no client instrumentation; small enough to run on the same VPS               |
| Language (server)       | TypeScript; Rust is a separate future phase                                             |                                                                                                                    |

---

## Architecture Diagram

```
┌─────────────────────────────────────────────────┐
│  Caddy (native on VPS)                           │
│  • HTTPS (Let's Encrypt, automatic)              │
│  • Static files: React SPA + landing page        │
│  • Reverse proxy /api/* → Hono server            │
│  • Reverse proxy /ws/*  → Hono server            │
└─────────────────┬───────────────────────────────┘
                  │
┌─────────────────▼───────────────────────────────┐
│  Node.js + Hono container                        │
│  • REST API  (/api/*)                            │
│  • WebSocket (/ws — multiplexed)                 │
│  • OIDC JWT validation middleware                │
│  • Business logic in server/src/services/        │
└────────┬────────────────────┬────────────────────┘
         │                    │
┌────────▼──────┐   ┌────────▼──────────────────┐
│  PostgreSQL   │   │  Object Storage            │
│  • All app    │   │  • Dev:  RustFS            │
│    data       │   │  • Prod: Hetzner OS        │
│  • LISTEN/    │   │  • S3-compatible API       │
│    NOTIFY     │   │  • User images             │
│    for WS     │   │  • Spritesheets            │
│    broadcast  │   └───────────────────────────┘
└───────────────┘
```

---

## REST API Routes

All persistent operations are server-mediated. The client never writes directly to the
database.

| Route                                           | Purpose                                      |
| ----------------------------------------------- | -------------------------------------------- |
| `POST /api/adventures`                          | Create adventure                             |
| `GET /api/adventures`                           | List user's adventures                       |
| `GET /api/adventures/:id`                       | Get adventure                                |
| `PATCH /api/adventures/:id`                     | Update adventure (name, description, image)  |
| `DELETE /api/adventures/:id`                    | Delete adventure (cascades to all children)  |
| `POST /api/adventures/:id/maps`                 | Create map                                   |
| `GET /api/adventures/:id/maps`                  | List maps                                    |
| `GET /api/adventures/:id/maps/:id`              | Get map                                      |
| `PATCH /api/adventures/:id/maps/:id`            | Update map                                   |
| `POST /api/adventures/:id/maps/:id/clone`       | Clone map                                    |
| `POST /api/adventures/:id/maps/:id/consolidate` | Consolidate map changes                      |
| `DELETE /api/adventures/:id/maps/:id`           | Delete map                                   |
| `POST /api/adventures/:id/maps/:id/changes`     | Write incremental map change (test-only — production clients use the WebSocket `mapChange` frame) |
| `GET /api/adventures/:id/players`               | List players                                 |
| `PATCH /api/adventures/:id/players/:uid`        | Update player (allowed, characters)          |
| `PUT /api/adventures/:id/players/:uid/characters/:characterId`    | Upsert a single character          |
| `DELETE /api/adventures/:id/players/:uid/characters/:characterId` | Delete a single character          |
| `DELETE /api/adventures/:id/players/me`         | Leave adventure                              |
| `POST /api/adventures/:id/invites`              | Create invite                                |
| `POST /api/invites/:id/join`                    | Join adventure via invite                    |
| `POST /api/images`                              | Upload image (MIME validation, S3 + DB)      |
| `DELETE /api/images/:path`                      | Delete image                                 |
| `POST /api/adventures/:id/spritesheets`         | Upload spritesheet                           |
| `GET /api/admin/users?q=<term>`                 | Admin: account search (email / account id / external id) |
| `GET /api/admin/users/:id`                      | Admin: full account info (summary + tables)  |
| `PATCH /api/admin/users/:id`                    | Admin: set target's tier (`{ level }`)       |
| `POST /api/admin/users/:id/ban`                 | Admin: ban (soft-delete + S3 quarantine)     |

---

## WebSocket Room Model

Each map session is a WebSocket room. The transport is the single multiplexed
`/ws` socket — clients `subscribe` to a `mapChanges` scope keyed by `mapId` and
send `mapChange` frames over the same socket. The boundary "all writes go
through the server" still holds: REST handles one-shot operations (create /
patch / delete adventure, map, image, etc.) and the WebSocket frame handles
map change submission. Direct database writes from the client are not
possible.

```
Client WS frame {type: 'mapChange', adventureId, mapId, chs, idempotencyKey}
    │
    ▼
ws handler → insertMapChangesInTx()  →  PostgreSQL (INSERT)  →  NOTIFY map_changes
                                                                    │
                                                                    ▼
                                                LISTEN handler  →  notifyMapChange(mapId)
                                                                    │
                                                                    ▼
                                                   every WebSocket subscribed to that mapChanges scope
```

PostgreSQL LISTEN/NOTIFY means that if the server is ever scaled to multiple instances,
each instance's rooms stay in sync via the database notification channel.

The REST endpoint `POST /api/adventures/:id/maps/:id/changes` still exists, but
only as a convenience for the server-side integration test helpers
(`server/src/__tests__/helpers.ts:postMapChanges`). Production clients submit
exclusively via the WebSocket frame.

Bidirectional ephemeral messages (`ping`, `measurement`) are not currently implemented.
See @docs/EPHEMERAL_WS.md.

---

## Auth: Zitadel OIDC

Wall & Shadow acts as an OIDC Relying Party. Zitadel issues JWTs; the server validates
them on every request via JWKS (`was-web/server/src/auth/oidc.ts`). The server creates or
looks up a `users` row on first login.

**Account types**:

| Type              | New signups (prod)? | Notes                                                          |
| ----------------- | ------------------- | -------------------------------------------------------------- |
| Email/password    | No                  | Legacy accounts only; password reset via admin endpoint        |
| Google (federated)| Yes, via Zitadel    | Google federation configured in Zitadel, not in the app        |
| Passkey           | Yes — future default| Users can link when ready; no forced migration                 |

In local dev (`import.meta.env.DEV`), the login page shows both the email/password form and
the OIDC button so E2E tests and local experimentation work without a Zitadel round-trip.

**Tiers and admin role**. Every account has a `level` (`basic` / `higher` / `admin`); see
`packages/shared/src/data/policy.ts` for per-tier limits. `admin` is a tier value, not a
separate role — its only behavioural difference is access to `/api/admin/*` (gated by
`adminMiddleware`) and the corresponding SPA pages. A single admin is bootstrapped by hand
after the tier migration (see `docs/DEVELOPMENT.md`); further admins are promoted from the
account-info page.

**Ban**. The admin "Ban user" action is permanent and unreversed by design. It sets
`users.bannedAt`, soft-deletes the target's adventures / maps / images
(`deletedAt` columns; read paths filter them out), rewrites their S3 image keys from
`images/` to `quarantine/`, scrubs their footprint out of other users' content (shared
helper used by both `deleteUser` and `banUser`), and immediately disconnects the target's
live WebSocket connections. There is no unban.

---

## Database Schema

Source of truth: `was-web/server/src/db/schema.ts`. Top-level tables:

```
users               — OIDC provider_sub + cached email/name/level
adventures          — owned by a user
adventure_players   — (adventure_id, user_id) — ON DELETE CASCADE from adventures
maps                — ON DELETE CASCADE from adventures
map_changes         — JSONB chs[] array — ON DELETE CASCADE from maps
                      incremental=false row is the consolidated base state
images              — ON DELETE CASCADE from users
spritesheets        — ON DELETE CASCADE from adventures
invites             — ON DELETE CASCADE from adventures
app_config          — key/value store (e.g. version info)
```

`ON DELETE CASCADE` handles recursive cleanup: deleting an adventure removes all maps,
players, changes, spritesheets, and invites automatically.

---

## Deployment

### Production (systemd + Docker)

The VPS is provisioned by Ansible (`ansible/playbook.yml`): installs Docker, renders a
systemd unit per environment from `ansible/templates/wallandshadow.service.j2`.

Each unit runs `docker run --network host --env-file /etc/wallandshadow/<env>.env`
and reads its image from `/etc/wallandshadow/<env>.image` via `EnvironmentFile`. Deploys
write the image pinned by digest (`…:<sha>-<env>@sha256:<digest>`), so the VPS runs
exactly the image CI built.

Deploy is a three-line shell operation over SSH:

```bash
printf 'IMAGE=%s\n' "$NEW_IMAGE" > /etc/wallandshadow/<env>.image
systemctl restart wallandshadow-<env>.service
systemctl is-active --quiet wallandshadow-<env>.service
```

Caddy and PostgreSQL run natively on the VPS (managed by Ansible), not as containers.

Everything that must survive a server rebuild lives on a Hetzner volume mounted at
`/mnt/pgdata`: PostgreSQL's data directory, the generated secrets (database password,
JWT secret) and Caddy's certificates. Both IP addresses are reserved Primary IPs. The
root disk holds only what Ansible re-renders, so the server can be rescaled or rebuilt
without losing data — see @docs/SERVER_OPERATIONS.md.

### CI Pipeline

`.github/workflows/ci.yml` is the single CI workflow. It runs on **every** pull
request, including stacked pull requests whose base is another branch, with no
`paths:` filter, so it always reports — which is what lets `CI gate` be a
required status check in branch protection.

Path filtering happens *inside* the workflow. A leading `changes` job
(`dorny/paths-filter`) emits one boolean per area; each verification job is
skipped when its files are untouched. The terminal `ci-gate` job depends on all
of them with `if: always()` and fails only on `failure` or `cancelled` — a
skipped job counts as a pass.

```
on: pull_request          (always runs)
    workflow_call         (force_all: true — used by the deploy workflows)

jobs:
  changes      always      →  web / server / dockerfile / workflows / ansible / infra booleans
  web          if web      →  npm run build · npm run lint · npm test · npm run test:shared
                              · npm run test:smoke (loads build/ in Chromium)
  server       if server   →  tsc --noEmit · lint · drizzle-kit push · test
                              (against real PostgreSQL + RustFS service containers)
  dockerfile   if docker   →  hadolint · BuildKit build checks · shellcheck entrypoint
  workflows    if wf       →  actionlint (with shellcheck on inline run: blocks)
  ansible      if ansible  →  ansible-playbook --syntax-check · ansible-lint · shellcheck
  infra        if infra    →  tofu fmt -check · tofu validate (-backend=false)
  ci-gate      always      →  REQUIRED CHECK — fails if any job above failed
```

The deployment jobs are statically validated only: **no image is built or pushed
by CI**, and no job requires a secret, so the whole workflow runs on fork pull
requests. `tofu init -backend=false` is what keeps the OpenTofu check free of
Hetzner credentials.

The **production bundle smoke test** at the end of the `web` job is the only
check that executes the built application. Everything else in CI reasons about
the source: a bundler, module-resolution or code-splitting regression compiles,
lints and unit-tests cleanly, and only fails when a browser runs it — which is
how PR #398 reached a fully green CI while rendering a blank page (issue #402).
It serves `build/` as static files and loads three routes in Chromium, failing
on any uncaught exception, console error, or empty React root. There is
deliberately no database, object storage or API server behind it: it asks
whether the bundle runs at all, not whether the app behaves. Behaviour is the
e2e suite's job, and that still only runs by hand.

Deploys are separate workflows. `deploy-server-test.yml` (push to `main`) and
`deploy-server-production.yml` (manual) build the image, push it to
`ghcr.io/OWNER/wallandshadow:SHA`, and SSH to the VPS to flip the image tag and
restart the systemd unit. Both call `ci.yml` with `force_all: true` first, so
every verification runs before anything ships — including on a manual production
dispatch from a ref that branch protection never saw.

`early-warning.yml` runs weekly (and by hand). It runs the whole of `ci.yml`
with `force_all: true` and builds the dev container on a fresh runner. It
catches breakage that arrives without a commit of ours: a download the dev
container needs disappearing or changing, or CI failing on something that
floats (the lockfile installs exactly, but the node, postgres and caddy
images, the runner image and the unpinned `pip install ansible ansible-lint`
move on their own). Pull requests that change `.devcontainer/` get the dev
container build too.

`image-scan.yml` also runs weekly (and by hand). It scans the production image
with Grype and reports fixable HIGH and CRITICAL vulnerabilities to the
Security tab, so a newly published vulnerability shows up without a commit of
ours. It is a separate workflow because `anchore/scan-action` needs an entry on
the repository's Actions allowlist, and GitHub rejects a whole workflow at
startup when one of its actions isn't allowed: kept apart, a missing entry
stops only the scan.

`crypto-posture.yml` also runs weekly (and by hand). It checks the live
deployment, not the code, against the cryptographic policy in
@docs/CRYPTOGRAPHY.md: post-quantum key exchange for TLS and SSH, and P-384 or
RSA-3072+ for the TLS certificate, the OIDC issuer's signing keys and the SSH
host keys. It needs no secrets, and doesn't run on pull requests because a
pull request hasn't changed what is deployed.

GitHub disables scheduled workflows in public repositories after 60 days
without activity; re-enable them from the Actions tab if the weekly runs stop.

Dependabot opens monthly version-update PRs (`.github/dependabot.yml`);
security updates arrive as advisories are published.

### Hosting (Hetzner Cloud)

| Resource               | Spec            | Cost (approx.)    |
| ---------------------- | --------------- | ----------------- |
| VPS (CPX21)            | 3 vCPU, 4GB RAM | ~€7-8/month       |
| Hetzner Object Storage | 1TB included    | ~€5-7/month       |
| **Total**              |                 | **~€12-15/month** |

Data centres: Nuremberg / Falkenstein (Germany), Helsinki (Finland). All EU, GDPR-native.

If PostgreSQL self-management becomes a burden: **Scaleway Managed PostgreSQL** (~€7/month)
is the easiest upgrade — French, EU-only, data centres in Paris/Amsterdam/Warsaw.

---

## Open Questions

- **Managed PostgreSQL**: Self-manage on VPS vs Scaleway managed — current leaning: self-manage.
- **Ephemeral WebSocket messages**: should we build `ping` / `measurement`? See @docs/EPHEMERAL_WS.md.
- **Analytics**: which tool, and is it worth it at current traffic? See @docs/ANALYTICS.md.
- **Phase 6 (future)**: rewrite the Hono server in Rust (Axum/Actix). API contract and PostgreSQL schema stay identical; swap the binary.
