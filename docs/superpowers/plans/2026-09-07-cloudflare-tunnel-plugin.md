# Cloudflare Tunnel Plugin Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A dev-only `tunnel` plugin that provisions a persistent Cloudflare named tunnel from env vars, runs a supervised `cloudflared` connector, and announces the public URL via the existing `tunnel.connected` runtime event.

**Architecture:** Stateless reconcile against the Cloudflare API every boot (find-or-create tunnel by deterministic name, fetch connector token, ensure proxied CNAME), then spawn/supervise the `cloudflared` binary and emit `tunnel.connected`. Zero core changes — `packages/senly/src/context/init.ts` already mirrors the event onto `ctx.tunnelURL`.

**Tech Stack:** TypeScript, zod, `@senly/std-env`, node:child_process, vitest.

**Spec:** `docs/superpowers/specs/2026-09-07-cloudflare-tunnel-plugin-design.md`

## Global Constraints

- Env contract (already in `packages/std-env/src/env.ts` — reuse `ENV`, do not add new vars): `SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID` (required), `SENLY_TUNNEL_CLOUDFLARE_TOKEN` (required), `SENLY_TUNNEL_CLOUDFLARE_HOSTNAME` (required, full hostname), `SENLY_TUNNEL_CLOUDFLARE_WORKER_NAME` (optional tunnel name, default `senly-<appName slugified>`).
- Stateless: no DB tables, no state files. Cloudflare is the source of truth.
- Dev-only: plugin no-ops when `!isDevelopment()` (status endpoint reports `disabled`).
- Plugin id `"tunnel"`, endpoint namespace `tunnel`, no reserved-namespace collisions.
- No new dependencies. Biome formatting, tabs, repo test conventions (`@/core/...` alias in tests).

---

### Task 1: Cloudflare API client

**Files:**

- Create: `packages/senly/src/plugins/tunnel/cloudflare.ts`
- Test: `packages/senly/tests/plugins/tunnel/cloudflare.test.ts`

**Interfaces:**

- Produces: `createCloudflareClient({ accountId, apiToken, fetch? })` → `{ findTunnelByName(name), createTunnel(name), getTunnelToken(id), listAccountZones(), ensureCname({ hostname, tunnelId }) }`; `CloudflareApiError` on non-success (carries `status`, `errors`).

Tests (mock `fetch`): find-by-name returns existing; create posts `{name, config_src:"token"}`; token GET parses `result`; ensureCname no-ops when record exists with same content, creates when missing, updates when different; zone suffix matching picks the zone whose name is a suffix of the hostname (longest match).

### Task 2: `cloudflared` binary resolution + supervisor

**Files:**

- Create: `packages/senly/src/plugins/tunnel/cloudflared.ts`
- Test: `packages/senly/tests/plugins/tunnel/cloudflared.test.ts`

**Interfaces:**

- Produces: `resolveCloudflaredBinary()` (env `SENLY_TUNNEL_CLOUDFLARED_PATH` → PATH lookup → cached download into `~/.cache/senly/bin`), `startConnector({ binary, token, logger })` → `{ ready: Promise<void>, stop(): Promise<void>, url: null }`. Readiness: child stderr matches `/Registered tunnel connection/` within 30s; crash → restart with exponential backoff (1s→30s cap); `stop()` kills the child gracefully.

Tests: stub shell script as binary (prints readiness line to stderr, then sleeps); assert `ready` resolves; assert stop terminates; assert restart-after-exit via a stub that exits once then holds.

### Task 3: Reconcile + plugin wiring + status endpoint

**Files:**

- Create: `packages/senly/src/plugins/tunnel/reconcile.ts`, `packages/senly/src/plugins/tunnel/index.ts`
- Test: `packages/senly/tests/plugins/tunnel/tunnel.test.ts`

**Interfaces:**

- Consumes: Task 1 client, Task 2 supervisor, `ENV` from `@senly/std-env`, `defineSenlyPlugin`, `defineSenlyErrors`, `createPaymentEndpoint`.
- Produces: `cloudflare()` plugin factory (from `plugins/tunnel/index.ts`, re-exported from the `@senly/core/plugins` barrel), `resolveTunnelConfig()` → validated `{ accountId, apiToken, hostname, tunnelName }` or throws `errors.missingEnv({ message })`; reconcile flow `provisionTunnel({ logger, appName })` → `{ url, tunnelId, hostname }`; status endpoint `GET /tunnel/status` → `{ state, url?, tunnelId?, hostname? }`.

Tests: missing env → error names the variable; end-to-end with mocked fetch + stub binary asserts `runtimeEvents.emit({ type: "tunnel.connected", data: { url } })` with `https://<hostname>`; production `NODE_ENV` → no-op state `disabled`; endpoint returns current state.

### Task 4: Verification

- [x] `bun vitest run tests/plugins/tunnel` — all pass
- [x] `bun run lint` and `bun run typecheck` clean
- [x] Update spec Status line to Implemented
