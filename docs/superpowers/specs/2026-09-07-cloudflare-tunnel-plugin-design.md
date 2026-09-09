# Cloudflare Tunnel Plugin — Design

Date: 2026-09-07
Status: Implemented (packages/senly/src/plugins/tunnel)
Scope: `packages/senly/src/plugins/tunnel` (in-core plugin)

## Problem

Daraja (Safaricom) requires HTTPS callback URLs. During local development the
merchant app runs on `localhost`, so callbacks cannot arrive. Senly already
anticipates the solution: `ctx.tunnelURL` exists on the runtime context
(`packages/senly/src/init/base.ts`, `context/create-payment-context.ts`) and
`context/init.ts` subscribes to the runtime event `tunnel.connected`, mirroring
`event.data.url` onto `ctx.tunnelURL`, which `resolveCallbackUrl` consumes to
build STK Push `CallBackURL`s in development. The tunnel itself is the missing
half and is built here as a plugin.

## Goals

- Dev-only: production keeps using the merchant's real public URL
  (`ENV.SENLY_URL`), unchanged.
- Traffic routes through the **user's own Cloudflare account**, never ours.
- Stable URL: the same app gets the same public URL on every restart,
  reconnect, and machine — persisted, not random per boot.
- Zero dashboard steps: everything provisioned via the Cloudflare API from
  environment variables.

## Non-goals

- Production tunneling, quick tunnels (`trycloudflare.com` random URLs),
  non-Cloudflare providers, dashboard/studio exposure, per-developer random
  subdomains.

## Configuration (env-only)

| Variable                              | Required | Purpose                                                                               |
| ------------------------------------- | -------- | ------------------------------------------------------------------------------------- |
| `SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID`  | yes      | Cloudflare account owning the tunnel                                                  |
| `SENLY_TUNNEL_CLOUDFLARE_TOKEN`       | yes      | API token with `Cloudflare Tunnel: Edit` (account scope) and `DNS: Edit` (zone scope) |
| `SENLY_TUNNEL_CLOUDFLARE_HOSTNAME`    | yes      | Full public hostname routed to the tunnel (e.g. `myapp.dev.mytunnel.com`)             |
| `SENLY_TUNNEL_CLOUDFLARE_WORKER_NAME` | no       | Tunnel name; defaults to `senly-<appName slugified>`                                  |
| `SENLY_TUNNEL_CLOUDFLARED_PATH`       | no       | Explicit `cloudflared` binary path; otherwise PATH lookup, then cached download       |

Missing required vars → plugin init fails with a clear error code naming the
variable.

## Hostname strategy

The user provides the full public hostname (`SENLY_TUNNEL_CLOUDFLARE_HOSTNAME`);
the tunnel name is deterministic (`senly-<appName slugified>` unless
`SENLY_TUNNEL_CLOUDFLARE_WORKER_NAME` overrides it). Same app → same tunnel and
same hostname everywhere; the DNS CNAME is created once and reused.

## Stateless reconciliation

The plugin holds no state of its own — Cloudflare is the source of truth and
all identifiers are deterministic (tunnel name from `appName`, hostname from
env), so every boot is a pure reconcile against the API:

1. `GET tunnel by name` (reuse, or create if genuinely absent — the tunnel
   object is permanent, so this pins the URL).
2. `GET tunnel/{id}/token` for the connector token.
3. Ensure DNS CNAME `<hostname>` → `<tunnelId>.cfargotunnel.com` (proxied).

Three API calls per boot, no schema table, no local state files, and nothing
to lose or go stale — a wiped database changes nothing.

## Data plane: `cloudflared` connector binary

- Auto-downloaded on first use into `~/.cache/senly/bin` (per-OS/arch release
  asset), checksum-verified; skipped if already on PATH or cached.
- Spawned as a supervised child process:
  `cloudflared tunnel run --token <connectorToken>`.
- Ready when the child logs `Registered tunnel connection` (poll output with
  timeout).
- Crash → restart with exponential backoff; parent process exit → graceful
  child shutdown. The tunnel object and DNS record persist regardless.

## Plugin shape

```ts
defineSenlyPlugin({
	id: "tunnel",
	endpoints: {
		status, // rpc: /api/billing/tunnel/status → { url, state, tunnelId, hostname }
	},
	init: async (ctx) => {
		// 1. read + validate env
		// 2. reconcile against Cloudflare API (stateless)
		// 3. ensure cloudflared binary
		// 4. spawn connector, await readiness
		// 5. ctx.runtimeEvents.emit({ type: "tunnel.connected", data: { url } })
		// 6. supervise (backoff restarts), teardown hook
	},
});
```

Zero core changes required: the plugin emits the `tunnel.connected` event that
`context/init.ts` already consumes. The `status` endpoint lets tooling (future
dashboard/studio) inspect tunnel state.

## Error handling

New plugin error codes via `SenlyPluginErrorDefinition`: missing-env,
api-error (Cloudflare 4xx/5xx with retried GETs), dns-conflict (existing CNAME
pointing elsewhere → overwrite with explicit log), connector-failed (readiness
timeout / repeated crash). Init failure aborts boot per existing plugin run
semantics, with actionable messages.

## Security

- No local state: no connector token or tunnel metadata is persisted
  anywhere — every boot re-fetches it from the Cloudflare API.
- API token only ever read from env; never logged.
- Callback security is unchanged: Daraja callbacks still pass the Safaricom IP
  allowlist plus optional per-transaction HMAC callback token.
- Outbound webhook SSRF guard (`validate-destination.ts`) unaffected — tunnel
  is ingress-only.

## Testing

- Unit: reconcile logic against a mocked Cloudflare REST API —
  create-when-missing, reuse-when-present, recreate-when-deleted, CNAME
  upsert, env validation, subdomain slug determinism.
- Integration: stub `cloudflared` script that prints the readiness line,
  asserting `tunnel.connected` fires and `ctx.tunnelURL` is set on a real
  `createSenly` instance (pins the core contract).
- Smoke (manual, real token): dev server up → `tunnel/status` returns the
  public URL → STK Push registers the tunnel callback URL.

## Future

The same tunnel can later expose the planned studio/dashboard devtool; that is
explicitly out of scope here.
