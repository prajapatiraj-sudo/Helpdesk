# Helpdesk AI

AI-powered ticket management system. Students submit support requests **by email only** (there is no student-facing web UI or "create ticket" button) — inbound emails are parsed by a webhook, optionally classified by an LLM, and either auto-resolved or routed to the Agent/Admin dashboard. See `Project-scope.md` for the full workflow and `tech-stack.md` for stack rationale.

Monorepo layout (bun workspaces):
- `client/` — React + Vite + TypeScript SPA
- `server/` — Express + TypeScript API (Prisma/PostgreSQL, Better Auth, pg-boss job queue)
- `core/` — `@helpdesk/core`, shared Zod schemas / enums / types used by both client and server

## Prerequisites

- [bun](https://bun.sh) — `curl -fsSL https://bun.sh/install | bash`
- PostgreSQL (a local instance, or run one via Docker — see below)
- Node.js (already required transitively by some tooling; v20+ recommended)

## 1. Install dependencies

```bash
bun install
bun run build:core   # client & server import compiled core/dist, not core/src
```

## 2. Start PostgreSQL

Easiest via Docker (pick a free host port — `5432` may already be taken by another local Postgres):

```bash
docker run -d --name helpdesk-postgres \
  -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=helpdesk \
  -p 5434:5432 postgres:15-alpine
```

## 3. Configure environment

Create `server/.env` (this file is gitignored — never commit it):

```env
DATABASE_URL=postgresql://postgres:postgres@localhost:5434/helpdesk?schema=public
BETTER_AUTH_SECRET=<generate with: openssl rand -base64 32>
BETTER_AUTH_URL=http://localhost:5000
CLIENT_URL=http://localhost:5000
WEBHOOK_SECRET=<generate with: openssl rand -hex 20>
PORT=5000
NODE_ENV=production

# Used only by `bun run db:seed` to create your admin login
ADMIN_EMAIL=admin@example.com
ADMIN_PASSWORD=<pick a password>

# Optional — app runs fine without these, just with reduced functionality:
# GROQ_API_KEY=          # enables AI ticket classification + AI auto-resolve replies
# SENDGRID_API_KEY=      # enables actually sending outbound emails (otherwise simulated/logged)
# SUPPORT_EMAIL=         # "from" address for outbound emails
```

`BETTER_AUTH_URL`/`CLIENT_URL` must match whatever origin the app is actually served from (see [Exposing via ngrok](#exposing-via-ngrok) below for the tunneled case).

## 4. Migrate + seed the database

```bash
cd server
bun run db:migrate:prod   # applies existing prisma/migrations non-interactively
bun run db:seed           # creates your admin (from .env), a test agent, and 100 sample tickets
cd ..
```

`db:seed` always creates (if not already present):
- Your admin account, from `ADMIN_EMAIL` / `ADMIN_PASSWORD`
- A pre-seeded test agent: `agent@example.com` / `password123`
- The internal `ai@helpdesk.system` agent account (used to attribute AI-authored replies)

Sign-up is disabled by design (`disableSignUp: true` in `server/src/auth.ts`) — these seeded accounts are the only way to log in.

## 5. Run the app

**Development** (hot reload, two ports):
```bash
bun dev:server   # Express API on :5000
bun dev:client   # Vite dev server on :5173
```

**Production-style** (single port, serves built client + API together — required if exposing via a single ngrok tunnel):
```bash
bun run build                       # builds core -> client -> server
NODE_ENV=production bun --cwd server start   # serves client/dist + API on :5000
```

Health check: `curl http://localhost:5000/api/health`

## Exposing via ngrok

Because the client's API base URL resolves to `window.location.origin` at runtime, a single ngrok tunnel needs to front **both** the UI and the API — so run the app in **production mode** (step 5, single port 5000) rather than the split dev servers.

```bash
ngrok config add-authtoken <YOUR_NGROK_AUTHTOKEN>
ngrok http 5000
```

Copy the printed `https://<random>.ngrok-free.app` (or `.dev`) URL, then update `server/.env`:
```env
BETTER_AUTH_URL=https://<your-ngrok-url>
CLIENT_URL=https://<your-ngrok-url>
```
Restart the server (`NODE_ENV=production bun --cwd server start`) so it picks up the new values — without this, Better Auth rejects requests from the ngrok origin (`trustedOrigins` in `server/src/auth.ts`) and CORS (`server/src/index.ts`) will block the browser.

Free-tier ngrok URLs change every time the tunnel restarts, so this `.env` edit + server restart is needed each time.

## Creating a test ticket

There is no "create ticket" UI — tickets are only created via the inbound-email webhook (simulating a student emailing support):

```bash
curl -X POST "http://localhost:5000/api/webhooks/inbound-email?secret=<YOUR_WEBHOOK_SECRET>" \
  -H "Content-Type: application/json" \
  -d '{
    "from": "student@example.com",
    "name": "Some Student",
    "subject": "Your subject",
    "body": "Ticket description text"
  }'
```

> **Known issue:** passing a `"category"` field (e.g. `"Technical Question"`) currently crashes this endpoint — `server/src/routes/webhook.ts` maps it to an invalid Prisma enum value and, because the handler isn't wrapped in the app's usual `asyncHandler`, the request hangs instead of returning an error. Omit `category` for now and let the ticket stay uncategorized (or get AI-classified if `GROQ_API_KEY` is set).

Once created, log in to the dashboard to view, categorize, assign, and reply to the ticket.

## Tests

```bash
# Client unit/component tests (Vitest)
cd client && bun run test:run

# E2E (Playwright, from repo root)
bun run test:setup   # resets/seeds the helpdesk_test database
bun run test:e2e
```

## Deployment

See `Dockerfile` / `docker-compose.yml` for the containerized build (bundles Postgres, builds `core` → `client` → `server`, and serves everything from a single Express process) and `railway.toml` for the Railway deployment config.
