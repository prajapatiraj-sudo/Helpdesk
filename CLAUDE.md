# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project overview

AI-powered helpdesk ticket management system. Students submit tickets **by email only** (no student accounts/UI). Inbound emails are parsed via a SendGrid webhook, classified by an LLM (Groq/Llama), and either auto-resolved by AI or routed to the Agent/Admin web dashboard. See `Project-scope.md` for full workflow rules and `tech-stack.md` for the stack rationale.

This is a **bun workspace monorepo** with three packages: `client` (React SPA), `server` (Express API), `core` (`@helpdesk/core`, shared Zod schemas/enums/types).

## Commands

Run from repo root unless noted. Package manager is **bun** (see `bun.lock`); a `pnpm-lock.yaml` also exists but bun is the one actually used by scripts/Docker.

```bash
bun install:all              # install all workspaces
bun run build:core           # build @helpdesk/core (must happen before client/server typecheck against it)
bun run build                # build core -> client -> server, in that order
bun dev:server                # server/: bun --watch src/index.ts
bun dev:client                # client/: vite dev server

# server/ (cd server first)
bun run db:migrate            # prisma migrate dev
bun run db:migrate:prod       # prisma migrate deploy (used in prod start/Docker CMD)
bun run db:generate           # prisma generate
bun run db:studio             # prisma studio
bun run db:seed               # bun prisma/seed.ts (requires ADMIN_EMAIL/ADMIN_PASSWORD env)

# client/ (cd client first)
bun run lint                  # oxlint
bun run test                  # vitest watch mode
bun run test:run              # vitest run once
bun run test:run <path>       # run a single test file

# e2e (root)
bun run test:setup            # reset/seed the helpdesk_test DB (scripts/test-setup.ts)
bun run test:e2e              # test:setup + bunx playwright test
bunx playwright test e2e/inbound.spec.ts   # run a single e2e spec
```

There is no server-side unit test runner configured — only Vitest (client) and Playwright (e2e, root `e2e/` dir).

## Architecture

### Monorepo dependency flow
`core` has zero dependency on `client`/`server`. Both `client` and `server` depend on `@helpdesk/core` (workspace link) for shared Zod schemas (`core/src/schemas/`), enums (`UserRole`, `TicketStatus`, `TicketCategory` in `core/src/enums/`), and shared types. **After changing anything in `core/src`, run `bun run build:core`** before the change is visible to client/server (they import from `core/dist`, not `core/src`).

Never hardcode role/status/category strings in client or server code — always import the enum from `@helpdesk/core`.

### Server (`server/src`)
- `index.ts` — Express app entrypoint. Mounts Better Auth at `/api/auth/*` (before `express.json()`), then `/api/admin/*` (wrapped in `requireAdmin` middleware) -> `routes/users.ts`, `/api/webhooks/*` -> `routes/webhook.ts`, `/api/tickets` -> `routes/tickets.ts`, `/api/tickets/:ticketId/messages` -> `routes/replies.ts`. Serves the built client SPA as static files in production. Global error handler + Sentry are registered last.
- **Express is v4**, not v5 — async route handlers must still be wrapped (see the local `asyncHandler` in `index.ts`); rejected promises are not auto-forwarded to error middleware.
- `auth.ts` — Better Auth config (Prisma adapter, email/password, custom `role` field on `user` defaulting to `"agent"`). Sign-up is disabled by default (`disableSignUp: true`, override via `BYPASS_DISABLE_SIGNUP=true`). A global `after` hook strips the session `token` before responses go out.
- `queue.ts` — pg-boss job queue (uses `DATABASE_URL` as its own store). Registers two workers: `classify-ticket` (LLM categorizes a new ticket into GENERAL/TECHNICAL/REFUND) and `auto-resolve-ticket` (`jobs/auto-resolve.ts`). Both use Groq (`llama-3.3-70b-versatile`) via the `ai` SDK, guarded by `GROQ_API_KEY` — if absent, jobs no-op and leave the ticket in a safe state (`open`).
- `jobs/auto-resolve.ts` — Loads `server/knowledge-base.md` and asks the LLM whether it can resolve the ticket using only that content; if yes, appends an AI reply message, emails the customer, and marks the ticket `resolved`; otherwise sets it `open` for a human agent. Any failure here always falls back to `open` (never leaves a ticket stuck in `processing`).
- `routes/webhook.ts` — `POST /api/webhooks/inbound-email?secret=...` (guarded by `WEBHOOK_SECRET`). Parses SendGrid inbound payloads with `@sendgrid/inbound-mail-parser` (supports both raw MIME and parsed key-value form). Threading: if the subject contains `[Ticket #<id>]`, the message is appended to that existing ticket instead of creating a new one. New tickets are auto-assigned to the seeded AI agent user (`ai@helpdesk.system`) and enqueue `classify-ticket` (if uncategorized) and `auto-resolve-ticket`.
- `routes/tickets.ts` — ticket list (filter by `status`/`category`/`search`, server-side sort via `sortBy`/`sortOrder`, server-side pagination via `page`/`pageSize`) and single-ticket detail; requires an active session.
- `routes/replies.ts` — agent reply logic lives here, kept separate from `tickets.ts` by convention (see "Modular architecture" below).
- Ticket lifecycle statuses: `new -> processing -> (resolved | open) -> closed`. `TicketCategory` DB enum values (`GENERAL`/`TECHNICAL`/`REFUND`) are `@map`-ed to human-readable strings ("General Question", etc.) in `prisma/schema.prisma`; the mirrored TS enum in `core/src/enums/ticket.ts` uses the human-readable strings as values directly.
- `utils/env-validator.ts` — fails fast (`process.exit(1)`) at startup if `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `CLIENT_URL`, or `WEBHOOK_SECRET` are missing.
- Env files: `.env` (dev), `.env.test` (used automatically when `NODE_ENV=test`, points at the `helpdesk_test` DB / port 5001).

### Client (`client/src`)
- Routing (`App.tsx`) has three guard wrappers: `ProtectedRoute` (any session), `AdminRoute` (`role === UserRole.ADMIN`, else redirect `/`), `PublicOnlyRoute` (redirect `/` if already logged in). Auth state comes from Better Auth's `useSession()` (`lib/auth-client.ts`), not a custom context.
- Data fetching: Axios (`withCredentials: true` for session cookies) + TanStack Query. Use `isLoading` for first load, `isFetching` for background refetches.
- Forms: React Hook Form + Zod (`@hookform/resolvers/zod`), reusing schemas from `@helpdesk/core` where shared with the backend.
- UI: shadcn components in `client/src/components/ui/`, Tailwind CSS v4 via `@theme inline` in `src/index.css` (no separate `tailwind.config`), path alias `@/` -> `client/src/`. Primary accent is orange (`oklch(0.608 0.207 48.07)`); use semantic classes (`bg-primary`, `text-foreground`, `border-border`), not hardcoded colors.
- Tickets table (`pages/Tickets.tsx`) uses `@tanstack/react-table` with server-side sort/pagination/filtering driven by the query params described above.
- Any HTML rendered via `dangerouslySetInnerHTML` (e.g. email bodies) **must** be sanitized with `DOMPurify.sanitize(...)` first.

### Testing conventions
- Client component/unit tests: Vitest + React Testing Library, colocated in `__tests__/` next to the component (e.g. `client/src/pages/__tests__/Tickets.test.tsx`). Use `renderWithQueryClient` from `client/src/test/test-utils.tsx` for anything using TanStack Query. Mock Axios with `vi.mock('axios')`/`vi.spyOn`.
- Keep E2E (Playwright, root `e2e/`) limited to cross-page flows, session/cookie handling, and the email webhook integration — logic coverable by a component test should be a component test, not an E2E test.
- `playwright.config.ts` boots both server and client and runs `e2e/global-setup.ts` (which calls `scripts/test-setup.ts` to force-reset/seed the `helpdesk_test` DB) before the suite.

### Modular architecture convention
New backend features go in their own route module rather than being bolted onto an existing router (e.g. reply logic lives in `routes/replies.ts`, not `routes/tickets.ts`). Reuse existing helpers/middleware/schemas instead of duplicating them.

## Deployment
Single Docker image (`Dockerfile`, bun+Alpine) builds `core` -> `client` -> `server` and serves the client's static build from the Express server in production (`NODE_ENV=production`). Container CMD runs `prisma migrate deploy` then starts the server. `docker-compose.yml` adds a local Postgres 15 container. `railway.toml` deploys the same Dockerfile on Railway.
