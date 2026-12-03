# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

Node.js (>= 22) + TypeScript service that recovers abandoned carts from a Magento 2 store. It runs as a long-lived Docker container (`node:22-alpine`, `restart: unless-stopped`) driven by `node-cron`: it polls Magento for active carts, picks the ones idle longer than a threshold, flags the matching deal in RD Station CRM, and notifies the responsible salesperson via a WhatsApp template message. Code comments, logs and commit messages are in Portuguese; commits follow Conventional Commits (`fix:`, `refactor:`, ...).

## Commands

There is no build step: `.ts` files run directly through `tsx` (`tsx` is a runtime dependency; `tsconfig.json` has `noEmit` and is only for type checking/IDE).

- `npm run dev` — run with hot reload (`tsx watch src/index.ts`). Note: the job runs once immediately on startup, so dev hits real external APIs/DB configured in `.env`.
- `npm start` — `node --import tsx src/index.ts` (same command as the Docker `CMD`, keeping Node as PID 1).
- `npm run start:prod` — same as `npm start` but loads `.env.production` via `node --env-file` (it wins over `.env`, since dotenv doesn't override existing vars). Hits production DB/RD/WhatsApp; stop the server container first to avoid duplicate notifications.
- `npm run typecheck` — `tsc --noEmit`; the only static check (no linter, no test suite).
- `docker compose up -d --build` / `docker compose logs -f` — deploy and read logs. Console logging goes to stdout/stderr; there is no log file.

## Architecture

Entry: `src/index.ts` schedules `App.start()` on `CHECK_INTERVAL_CRON` (and runs it once at boot), plus `App.clearDatabase()` daily at 21:00, which wipes the `carts` table — so the dedup state is per-day.

`src/App.ts` orchestrates the pipeline in `start()`:
1. `getCartsMagento` — `GET {MAGENTO_BASE_URL}/rest/all/V1/carts/search` filtered to `updated_at >=` today 03:00 server-local time (sent as UTC), `is_active=1`, `items_count>0`, first 100 only; carts without a customer firstname are dropped. `updated_at` is shifted by −3h (BRT).
2. `getCartsFromDatabase` + `filterNewCarts` — dedup against the MySQL `carts` table.
3. `filterCartsToProcess` — keep carts idle ≥ `CART_ABANDON_THRESHOLD_MINUTES`.
4. `saveCartsToRdStation` — get OAuth token, find organization by CNPJ, find its deal, move deal to `RD_DEAL_STAGE_ID`, create a follow-up call task for the deal owner. Any miss silently skips the cart.
5. `saveCartsToDatabase` — insert into `carts` (`ON DUPLICATE KEY UPDATE`).
6. `getSellerByCart` — seller id from the internal API `GET {API_HOST}/api/get-client/{cnpj}` (`API_HOST` is the full base URL, port included) (`salesperson_id`), phone from MySQL `celphone_seller`. Seller **5536** is the hard-coded fallback for both lookups.
7. `notifySellers` — POST WhatsApp template `carrinho_abandonado` (params: customer name, CNPJ, phone) to `WHATSAPP_API_URL`.

Layering: `App` → `controllers/` (static classes that wrap services in try/catch) → `services/` (axios/MySQL calls). Every layer returns the shared `IResponse` shape `{ success, message, data, error? }` from `src/interfaces/interfaces.ts`; callers check `success` instead of catching. Note `RdController` wraps the service's return value inside `data`, so the RD token is read as `tokenResponse.data.data`.

Cross-cutting:
- `src/db/MySql.ts` — singleton `mysql2/promise` pool; use `MySql.query(sql, values)` with `?` placeholders.
- RD Station OAuth tokens live in the MySQL `token` table (`type` = `rd_access_token` / `rd_refresh_token`, with `expire_at`); `RdService.getRdAccessToken` refreshes and writes them back.
- Errors are only logged to stderr (`console.error` / `logger.error`); there is intentionally no email/alert notification.
- `src/utils/logsPainel.ts` — client for the automation logs panel (ingest API, config in `src/config/logsConfig.ts`, no-op unless `LOGS_ENABLED=true`). `App.start()` and `App.clearDatabase()` are wrapped in `withLog(...)`, one panel record per run (`carrinho-abandonado-processar`, `carrinho-abandonado-limpar-base`). Services add events/counters through `currentLog()?.event/error/increment(...)` (AsyncLocalStorage, no signature changes). The helper never throws; keep new instrumentation free of customer PII (name, phone, CNPJ) — send only IDs.
- `src/index.ts` registers SIGTERM/SIGINT handlers: as PID 1 Node would otherwise ignore `docker stop`.
- `src/utils/logger.ts` — chalk console logger (`info/success/warning/error`).
- Config is read from `.env` via `dotenv` in one file per integration under `src/config/`.

## Conventions / gotchas

- ESM with `module: NodeNext`: relative imports must use the `.js` extension (e.g. `import App from "./App.js"`), and type-only imports must use `import type` (`verbatimModuleSyntax`).
- `tsconfig` enables `strict`, `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`.
- Cron schedules and `setHours(3, ...)` in `CartsService.getCartsMagento` use the process's local timezone; the container runs in UTC unless `TZ` is set.
