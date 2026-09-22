# Studio Webhooks Queue — Design

**Status:** Implemented (2026-09-15)
**Parent spec:** `docs/superpowers/specs/2026-09-08-senly-studio-design.md` (§ Webhooks)
**Feasibility scout:** `.superpowers/sdd/2026-09-15-studio-webhooks-queue/scout-report.md`

## As-built

Shipped on `dev` in two commits.

- **a9f0c18** `feat(studio): carry the event type on a delivery summary` —
  `deliverySummarySchema` gains `eventType`, mapped in `read.ts` from the
  delivery payload's `type` (`null` when the payload has none).
- **ab507ed** `feat(studio): a live webhooks delivery queue` — the `?view=`
  tab (`webhooks/search.ts` view enum), the tab header (`webhooks/list.tsx`),
  the Queue view (`webhooks/queue.tsx`: `WebhookQueue` + the `cutToWindow`
  and `responseCodeTone` helpers), and the row/tab CSS (`domain.css`).
- **999f5f9** `test(studio): carry the event type on the delivery retry
client fixture` — a gate fix: the now-required `eventType` was added to a
  retry-response mock that predated the field.

What actually shipped, verified against the code:

- The Queue is at `/webhooks?view=queue`; an unknown `view` self-heals to
  `endpoints`.
- It reads one bounded page —
  `useDeliveryList(client, { limit: DOMAIN_LIST_LIMIT_MAX })` with no
  `endpointId` — and cuts to the last 24h client-side via `cutToWindow`.
- Refetch is debounced 800ms (`TAIL_DEBOUNCE_MS`) off `useEventTail`; the
  live tail is gated on the tab being on screen and on the header's Live
  toggle (on by default; off pauses the tail and reads "Paused").
- Row columns are Code / Status / Event / Endpoint / Attempts / Delivered:
  response-code and status badges, event type via `orDash`, host via
  `hostOf`; each row links to `/webhook-deliveries/$id`.
- Delivered is the success timestamp (`deliveredAt`, stamped only on a 2xx),
  so it reads `—` until the delivery lands.
- Empty copy is a split title "No webhook deliveries in the last 24 hours."
  - body "Deliveries appear here as your app emits events."
- The capped note reads "Showing the most recent 100 deliveries."

## Goal

Give the Webhooks section a live **Queue**: a real-time feed of recent
webhook **deliveries** across every endpoint — response code, event type,
target URL, attempts, and time — for the last 24 hours, each row linking to
the delivery detail that already exists. It is the "Recent Queue" from the
reference mock, standing on its own without the surrounding analytics.

## Non-goals (explicitly out)

- **No metrics/analytics dashboard.** No stat cards, sparklines, hourly-activity
  chart, latency percentiles, top-events, or setup-summary. The user ruled the
  dashboard out; this spec is the Queue alone.
- **No packages/senly core change.** The delivery worker does not publish
  lifecycle updates to any bus (scout Q1), and we are not adding one now.
- **No new adapter time filter.** The 24h window is cut client-side from a
  bounded recent page (scout Q2).
- **No crypto ticker / Documentation tab** from the mock (webhookflare-specific
  / already covered by the nav's API Reference).

## Structure

`/webhooks` gains a two-tab header — **Endpoints · Queue** — with no dashboard:

- **Endpoints** (default): the existing endpoint list, unchanged.
- **Queue**: the live delivery feed. Reachable at `/webhooks?view=queue` (a
  self-healing search param on the existing route — no new route registration,
  no nav item; the Webhooks nav entry still points at `/webhooks`).

The tab is a segmented control at the top of the Webhooks page; switching tabs
rewrites `?view=` (replace, shareable). An unknown `view` heals to `endpoints`.

## The Queue

### Data source

The lane already lists deliveries across all endpoints:
`listWebhookDeliveries(limit, …, { endpoint_id?, status? })` with
`endpoint_id` omitted returns every endpoint's deliveries, newest first
(scout Q2). The Queue fetches one bounded recent page
(`limit = DOMAIN_LIST_LIMIT_MAX = 100`) and **cuts client-side at now − 24h** —
rows older than 24h are dropped from the view. If the newest 100 all fall
inside 24h, the feed shows 100 and a note that it is capped; if fewer than 100
fall in the window, it shows exactly those. No cursor paging on the Queue: it
is a recent feed, not a browsable archive (the Endpoints tab's per-endpoint
deliveries table keeps its pager for archive browsing).

### Row shape

Each row, newest first:

- **Response code** badge — `statusCode` (e.g. `200`, `502`), tone by class
  (2xx positive, 4xx/5xx negative, null/pending neutral). Mirrors the existing
  `statusTone` vocabulary.
- **Status** badge — the delivery `status` (SUCCEEDED/FAILED/PENDING/…), as the
  endpoint deliveries table already renders.
- **Event type** — e.g. `payment_intent.succeeded`. Sourced from the delivery
  payload's own `type` field, exposed as a new `eventType` on the delivery
  summary (see Contract). No per-row event lookup (scout Q3).
- **Target URL** — the endpoint `url` (already on the delivery summary), shown
  host+path via the existing `hostOf` helper.
- **Attempts** — `attempts`.
- **Time** — `createdAt` (relative-ish via `formatDateTime`, ISO in `title`).
- Row links to `/webhook-deliveries/$id` (the built detail).

Empty state when no deliveries in 24h: "No webhook deliveries in the last 24
hours. Deliveries appear here as your app emits events."

### Live behaviour (SSE as a refresh signal)

The runtime-events SSE (the existing events tail) carries domain events, which
are exactly what _trigger_ deliveries — so it is a sound **freshness signal**
even though it does not carry delivery rows (scout Q1/Q4). The Queue:

- Opens the existing events tail via `useEventTail` (no filter) while the Queue
  tab is active and the browser tab is visible.
- On each incoming runtime event, **debounces ~800ms and refetches** the
  deliveries query (a new event means new deliveries are landing; the debounce
  coalesces bursts). This reuses the SSE spine entirely — no new stream source,
  no core change.
- A small live indicator (the shared `domain-live` dot) shows the tail's
  connection state; when it is `open`, the feed is "live". A manual refresh
  button remains for when the tail is down.
- The tail is torn down when the Queue tab is left or the page unmounts
  (`useEventTail`'s `enabled` gate).

This is honest about its nature: the feed is delivery data pulled on a
signal, not pushed delivery events. The connection chip says "Live" only for
the signal; rows always come from the authoritative list read.

## Contract & lane changes

Minimal, additive:

- `deliverySummarySchema` (contract.ts) gains `eventType: z.string().nullable()`
  — the event type carried in the delivery's payload, `null` when the payload
  has none. All existing consumers ignore an added field; the endpoint
  deliveries table may optionally surface it later.
- `toDeliverySummary` (read.ts) maps `eventType` from the SDK delivery row's
  `payload.type` (the payload is already present on list rows — scout Q3), with
  a defensive read (`payload` unknown → `null`).
- No new route, op, query schema, or adapter method. The Queue reuses
  `listWebhookDeliveries` / `useDeliveryList` with no `endpointId` and
  `limit: DOMAIN_LIST_LIMIT_MAX`.

## UI structure

- `routes/webhooks/search.ts`: the webhooks list search gains `view:
"endpoints" | "queue"` (self-healing, default `endpoints`).
- `routes/webhooks/list.tsx`: renders the tab header and switches between the
  existing endpoint list and the new `<WebhookQueue />`.
- `routes/webhooks/queue.tsx` (new): the Queue view — the deliveries feed, the
  live-signal wiring (`useEventTail` + debounced refetch), the row table,
  empty/loading/error states, the live chip + refresh button.
- CSS: reuse `domain-*` classes; add only what the tab header and the queue row
  grid need in `domain.css` (single-owner).

## Error / loading / empty

- Loading: skeleton rows (the domain skeleton pattern).
- Error: `DomainErrorPanel` with retry (the deliveries read failing).
- Empty: the 24h empty-state copy above.
- Live down: the chip shows the tail state; the feed still loads and refreshes
  on the manual button — a dead signal never blocks the data.

## Testing strategy

- Pure helpers, unit-tested: the 24h client-cut (`within24h(createdAt, now)` or
  a `cutToWindow(rows, now, ms)` returning the kept rows + a `capped` flag), the
  response-code tone mapping, and the `?view=` search self-heal.
- Contract round-trip: a delivery summary with `eventType` parses; one without
  it (null) parses.
- Lane: `toDeliverySummary` exposes `payload.type` as `eventType` and yields
  `null` for a payload without a type (fake-driver, extend the existing
  domain-reads tests).
- Browser gate: the Queue tab lists recent deliveries, a live domain event
  triggers a debounced refetch (observed as a network refetch + a new row when
  the fixture emits), the response-code/status badges render, a row opens the
  delivery detail, empty-state on an endpoint with no recent deliveries, both
  themes.

## Out of phase (recorded)

- **True per-delivery real-time** (a `packages/senly` worker emit into
  `runtimeEvents` + a dedicated delivery stream) — the correct long-term fix
  (scout Q1a); deferred as a core change.
- **An adapter `created_at` window filter** — would replace the client-side 24h
  cut and let the Queue page beyond 100 rows; deferred (scout Q2).
- **The metrics dashboard** (cards, hourly chart, latency percentiles, top
  events, setup summary) — ruled out by the user; recorded here so a future
  phase can pick it up from the reference mock.
