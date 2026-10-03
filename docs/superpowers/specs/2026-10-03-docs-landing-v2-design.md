# Docs landing page v2 — design

Status: approved by the user in conversation, 2026-10-03. Supersedes the page
outline of `2026-10-03-docs-landing-page-design.md`; its copy rules still apply.

## Why a v2

The user: the hero is loved, everything below it "looks like scraps, dead, cheap,
no glamour". Code samples looked empty (`auth` appeared from nowhere) and used
`$api` + `body`. Every battery must be introduced as something people want now,
with motion like vite.dev, feature presentation like Stripe/Polar/Resend, and the
rules of lawsofux.com.

## Decisions

1. **Framework:** move the docs site from VitePress to **Fumapress** (MIT, Fumadocs
   - Waku, static mode) in a new workspace `apps/docs` (package `@senly/docs`).
     The VitePress site under `docs/` is deleted except `docs/superpowers/**`.
     The 218 Vitest pages are not ported. Reasons: React + Tailwind v4 + Base UI
     like `@senly/ui` and Studio; Twoslash works on TypeScript 7; first-party
     OpenAPI, search, llms.txt, sitemap, OG and link-validation plugins.
2. **Licensing:** stop shipping the VoidZero theme's commercial fonts (APK
   Protocol, KH Teka Mono) and its orange artwork. Fonts become **Geist** (display)
   - **Geist Mono** (code) + **Inter** (body, matches `@senly/ui`), all
     open-licensed. The orange artwork becomes a **code-drawn animated texture**
     (WebGL fragment shader: slow orange flow + grain, static CSS gradient fallback,
     paused off-screen and under reduced motion).
3. **SDK:** make the flat server-side API usable so samples read
   `billing.checkout.sessions.create({...})` — see "SDK change" below. Lands as
   its own PR before the docs PR.
4. **Motion:** code-built SVG/HTML + `motion` (already used by Studio) +
   Web Animations; one Rive illustration (plugin hub) authored as RML with the
   Rive CLI and played with `@rive-app/react-canvas`. Only one section animates
   at a time; animations start on scroll-into-view within 400 ms, pause when
   out of view, show a finished static frame under `prefers-reduced-motion`.

## Copy rules (unchanged, binding)

- Never name a payment provider, currency, country or phone format (M-Pesa,
  Mpesa, Daraja, Safaricom, STK, Paybill, Till, KES, KSh, shilling, Kenya, KRA,
  +254). Mock UIs show quantities, not money.
- Never explain internals (idempotency, rate limits, queues, workers, ledger,
  reconciliation, callbacks, Redis-as-concept, table names). Code may contain
  required config such as a Redis client; copy may not discuss it.
- No "why" section. Outcomes only (Stripe test).
- Claims must be true today: receipts are NOT sent automatically (template
  exists, nothing sends it); emails that are sent: invoice finalized, payment
  reminders, payment failed, trial ending, subscription canceled, benefits
  ready. Studio runs with `bunx senly-studio` (Bun-only CLI). `@senly/ui` is
  generic accessible primitives, not checkout widgets.
- Headlines ≤ 8 words, sublines ≤ 25 words, no paragraph > 40 words above the
  footer, code blocks ≤ 12 lines in sections (hero tabs may be longer).

## Laws of UX acceptance rules

- Von Restorff: ≤ 1 orange-filled element per viewport; primary CTA differs by
  weight/shape too.
- Hick: each section has exactly one action (button or text link).
- Choice overload: billing models are one tabbed showcase with a default tab,
  never four equal cards.
- Miller/chunking: 7 batteries max; 3–4 bullets max per battery.
- Common region / similarity: every battery section uses the same template
  (label, two-tone headline, subline, one action, one framed visual); identical
  heading sizes and visual radii across sections.
- Proximity: gap between sections ≥ 3× the largest gap inside a section.
- Serial position / peak-end: Billing first, Studio last and largest; page ends
  on the closing CTA with the install command (goal-gradient: install command
  in hero and closing CTA).
- Zeigarnik: tabbed showcases show an autoplay progress bar on the active tab.
- Doherty: tab/toggle/copy feedback paints < 100 ms.
- Fitts: buttons and tabs ≥ 44×44 px hit area, ≥ 8 px apart.
- Paradox of the active user: each battery shows a copyable command or snippet.

## Page (top to bottom)

### 0. Hero (keep the loved layout)

Split layout: left copy, right code window on the animated orange texture.

- H1: **Billing infrastructure for mobile money.**
- Sub: _Accept one-time payments, run subscriptions, bill for usage and unlock
  what customers paid for, from your own app and your own database._
- Actions: `Get started` → `/docs` (primary), `View on GitHub` (secondary).
- Install tabs npm/pnpm/yarn/bun → `<pm> add @senly/core`.
- Code window tabs (order, default first): `checkout.ts`, `billing.ts`,
  `auth.ts`, `db.ts`. Contents = the snippet files below, verbatim.

### 1. Billing — label `Billing`

- **Charge any way you like.**
- _One-time payments, subscriptions, usage and seats from one API. Access unlocks
  the moment a payment clears._
- Action: `Read the quickstart` → `/docs`.
- Tabs with autoplay progress (6 s each, stops on interaction):
  - **One-time:** checkout card → "Paid" → phone (user's reference style:
    line-art phone on dashed grid, lock screen clock, notification card)
    showing **Acme** · _Payment received. Pro is now active._
  - **Subscriptions:** plan timeline Trial → Active → Renewed with a playhead;
    invoice card ticks Draft → Open → Paid.
  - **Usage:** event dots stream into a meter; counter rolls (e.g. 1,204 API
    calls); invoice line "API calls × 1,204" updates in step.
  - **Seats:** avatars fill a team (8 of 10 seats); "Seat added · prorated".

### 2. Webhooks — label `Webhooks`

- **Every change, delivered.**
- _Signed events for payments, invoices and subscriptions. Verify in one call
  and replay any delivery._
- Snippet: `webhook.ts` (verify). Visual: live event timeline with current-time
  timestamps; events land `200 ✓`; one lands `500`, a **Replay** chip fires and
  it turns `200 ✓`.

### 3. Emails — label `Emails`

- **Emails your customers expect.**
- _Invoices, reminders, failed-payment and trial notices go out on their own,
  through the email provider you already use._
- Visual: an invoice email assembles, then drops into an inbox list alongside
  "Payment failed", "Your trial ends in 3 days". Provider tiles (Resend,
  Postmark, SendGrid, Amazon SES, Mailersend, Nodemailer); selecting one
  rewrites the single config line (`email: resendAdapter({ apiKey, from })`).

### 4. Schema — label `Schema`

- **One schema. Any database.**
- _Define tables once in TypeScript and get matching SQL for Postgres or MySQL._
- Visual: `defineTable` types out, SQL streams in, Postgres/MySQL toggle swaps
  the SQL (generated at build time from the real `@senly/schema` engine).

### 5. UI components — label `UI`

- **Components for every billing screen.**
- _Accessible React components that take your brand's colors, in light and dark._
- Visual: real `@senly/ui` components rendered live in a framed bento (plan
  picker with Tabs/Card/Button, Input OTP, Table, Toast, Chart), light/dark
  toggle scoped to the frame.

### 6. Plugins — label `Plugins`

- **Add what you need.** / _Write what you don't._
- _Connect sign-in, GitHub, Discord and Slack in one line each, or write your
  own without forking._
- Visual: Rive hub (core tile, plugin tiles snapping in) + code window whose
  `plugins: [...]` lines follow toggles (the existing playground behaviour).

### 7. Studio — label `Studio` (peak: largest visual)

- **Your billing, at a glance.**
- _One command opens every customer, invoice and event in your browser. Nothing
  to deploy._
- Command chip `bunx senly-studio`. Visual: terminal types the command, then a
  window opens with real Studio screenshots (Events, Webhooks, Usage, Command
  palette) on an autoplay tour with progress.

### 8. Closing

- **Start billing this afternoon.**
- _Your database. No cut of your revenue. Free and open source._
- Install command (copy) + `Get started` → `/docs`. Footer below with Docs,
  GitHub, Releases, Report a vulnerability, copyright `© 2026 Senly
contributors. MIT licensed.`

## Snippets (real files, type-checked in CI, rendered verbatim)

`apps/docs/snippets/*.ts`, compiled by `tsc --noEmit` in the docs workspace's
`check-types`, imported as raw text by the page.

```text
// db.ts
import { Redis } from "ioredis";
import { Pool } from "pg";

export const pool = new Pool({ connectionString: process.env.DATABASE_URL });
export const redis = new Redis(process.env.REDIS_URL!);

// auth.ts
import { betterAuth } from "better-auth";
import { pool } from "./db";

export const auth = betterAuth({
  database: pool,
  emailAndPassword: { enabled: true },
});

// billing.ts
import { createSenly } from "@senly/core";
import { betterAuth } from "@senly/core/plugins";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { auth } from "./auth";
import { pool, redis } from "./db";

export const billing = createSenly({
  appName: "Acme",
  database: pool,
  redis: ioRedisAdapter({ client: redis }),
  plugins: [betterAuth({ auth })],
});

// checkout.ts
import { billing } from "./billing";

export async function startCheckout(customerId: string, priceId: string) {
  const checkout = await billing.checkout.sessions.create({
    mode: "SUBSCRIPTION",
    customer_id: customerId,
    line_items: [{ price_id: priceId, quantity: 1 }],
    success_url: "/welcome",
    cancel_url: "/pricing",
  });
  return checkout.url;
}
```

(`checkout.url` only if the response type has it; otherwise return
`checkout.id`. Decided by the type checker, not by hand.)

## SDK change (`@senly/core`, separate PR, test-first)

1. Flat server-side calls (`billing.<ns>.<op>(data)`) accept an optional second
   argument `{ idempotencyKey?: string }`. When the endpoint requires an
   idempotency key and none is given, the flat call generates one per call
   (as the Stripe SDK does), so `billing.checkout.sessions.create({...})`,
   `billing.refunds.create`, `billing.paymentIntents.create/confirm` succeed.
   The key travels the same way an HTTP `idempotency-key` header does.
2. Flat call parameter types use the schema's **input** type, so fields with
   server defaults are optional (no currency or type literals forced into
   samples).
3. `ioRedisAdapter({ client })` accepts an `ioredis` `Redis` instance without a
   cast.
4. `$api` behaviour is unchanged. Tests cover: flat checkout create succeeds
   without a key; a supplied key replays (same session returned); flat price
   create compiles without currency; ioredis client typing (type test).

## Quickstart page (`/docs`)

One MDX page: Install → `db.ts` → `auth.ts` → `billing.ts` → mount the handler
(Next.js route and Hono) → `checkout.ts` → open Studio (`bunx senly-studio
./src/billing.ts`). Environment variables are named generically ("database
URL, Redis URL, your payment provider credentials"), never by provider.
Code blocks use Twoslash where the imports resolve.

## Verification

- Drive the running site at 320/360/768/1024/1440: no page overflow, rules
  above measured (orange fills per viewport, button counts per section, hit
  sizes, section gaps, heading sizes equal).
- Motion: each section animates on enter, pauses on exit, one at a time;
  reduced motion shows static finished frames; getAnimations() has no running
  infinite animations under reduce.
- Copy scan of text, alt, aria, meta and screenshots for forbidden terms and
  "Vitest/VoidZero/Jest".
- `bun run build` (includes docs) and docs type-check of snippets pass; link
  validation passes.
- Separate reviewer on each PR.
