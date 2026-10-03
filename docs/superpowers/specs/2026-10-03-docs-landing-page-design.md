# Docs landing page — design

Status: approved by the user in conversation, 2026-10-03.

## Goal

Replace the Vitest placeholder homepage of the docs site (`docs/`, VitePress on
`@voidzero-dev/vitepress-theme`) with a Senly landing page that explains what
Senly is and shows its batteries (billing primitives, Studio, plugins, schema
library, UI components, webhooks, email) the way the best product pages do.

Look: vitest.dev's frame (the theme already is that frame) plus
press.fumadocs.dev's interactions (install tabs under the hero, toggle-a-plugin
code window). Voice: Stripe and Polar.

## Copy rules (binding on every string, alt text, code comment and screenshot)

1. Never name a payment provider, country, currency or phone-number format.
   Forbidden anywhere on the page (case-insensitive): `M-Pesa`, `Mpesa`,
   `Daraja`, `Safaricom`, `STK`, `Paybill`, `Till`, `KES`, `KSh`, `Ksh`,
   `shilling`, `Kenya`, `KRA`, `+254`. Say "mobile money".
2. Never explain internals. Stripe test: if a line says how Senly works rather
   than what the customer gets, cut it. Forbidden concepts: idempotency, rate
   limits, queues, workers, jobs, retries-as-mechanism, state machines, ledger,
   double-entry, reconciliation, sweepers, callbacks, adapters (as a concept),
   connector, pairing, lanes, Redis, Kysely, Drizzle, BullMQ, XState, table or
   column names, schema internals.
3. No phone payment-prompt mockup. A phone may appear only as the "How it works"
   illustration below, and its notifications come from the merchant's app
   ("Acme"), never from a provider.
4. Buttons start with a verb; link text names its destination; sentence case;
   `…` never `...`; no exclamation marks; no "we"/"our" boasting.
5. Claims must be true of the code today. `@senly/ui` is general-purpose
   accessible React components (no checkout-specific components exist), so the
   copy says "for your billing screens", never "prebuilt checkout".
6. Code shown on the page is real public API that type-checks against the
   current packages (field names verified against
   `packages/senly/src/schemas/versions/2026-08-27/api/`).

## Visual system

- Dark only. `docs/index.md` keeps `theme: dark`.
- Frame: theme `.wrapper` boxed column with side rules, `.wrapper--ticks`
  corner ticks on section tops, sections separated by `border-t`, as on
  vitest.dev. One page-wide left edge: every section's content uses
  `px-5 sm:px-10`, heading blocks `py-14 lg:py-24`, grid cells `p-5 sm:p-10`.
- Type: theme marketing styles (`font-heading` APK Protocol headings, Inter
  body, KH Teka Mono for code/eyebrows). Eyebrows: mono, uppercase, xs,
  tracking-wide, `text-grey`.
- Two-tone headings (Polar/Stripe): the claim in `text-white`, the continuation
  in `text-grey`, either on the same line or the next. Implemented once in a
  shared `SectionHeading` component.
- Accent: Senly orange, `var(--color-brand)` (`#ff5800`), the only accent hue.
  One filled primary action per view (`.button.button--primary`).
- Code windows (Fumapress style): rounded-xl, `bg-[#0d0d10]`-class dark surface
  with a hairline border (`border-nickel`), a header bar with three muted
  dots and the filename in mono grey, line numbers in grey, code highlighted by
  Shiki `github-dark` (same theme as the docs' code blocks), horizontal scroll
  inside the window, never the page.
- Motion: only `opacity`/`transform`/`scale`/`color`/`background-color`/
  `border-color` transitions ≤ 300ms, named properties, all neutralised under
  `prefers-reduced-motion: reduce`.
- Responsive: works at 320, 360, 768, 1024 and 1440 px with no page-level
  horizontal scroll (`document.documentElement.scrollWidth <= innerWidth`).
- Accessibility: `:focus-visible` 2px ring in the brand color with
  `outline-offset: 2px`; tabs follow the WAI-ARIA tabs pattern (arrow keys,
  `aria-selected`, `aria-controls`); toggles are real `<button aria-pressed>`;
  decorative SVG `aria-hidden="true"`; screenshots have descriptive `alt`.
  The sections sit in one `<main id="main">`; the closing call to action and
  footer stay outside it. Copy buttons announce `Copied` or `Copy failed`.
  Text contrast ≥ 4.5:1 measured on its real background (grey `#867e8e` on
  `#16171d` must be measured; use `text-white/70` where grey fails).

## Page outline and copy (top to bottom)

Section order is fixed. Copy below is final unless it violates a copy rule.

### 1. Hero (split, vitest.dev layout)

Left column:

- H1: **Billing infrastructure for mobile money.**
- Subcopy: _Accept one-time payments, run subscriptions, bill for usage and
  unlock what customers paid for, from your own app and your own database._
- Buttons: `Get started` → `/guide/` (primary), `View on GitHub` →
  `https://github.com/selemondev/senly` (secondary, `target="_blank"`,
  `rel="noopener noreferrer"`).
- Install tabs (Fumapress style) under the buttons: `npm` `pnpm` `yarn` `bun`;
  commands `npm i @senly/core`, `pnpm add @senly/core`, `yarn add @senly/core`,
  `bun add @senly/core`; a copy button (`aria-label="Copy install command"`)
  that writes the visible command to the clipboard and shows a check for
  1.5 s. Selected tab persists in `localStorage` key `senly-pm`.

Right column: code window `senly.ts` on the theme's orange artwork
(`@assets/rolldown/hero-background.jpg`), showing exactly:

```ts
import { createSenly } from "@senly/core";
import { betterAuth } from "@senly/core/plugins";

export const senly = createSenly({
	appName: "Acme",
	database: pool,
	plugins: [betterAuth({ auth })],
});

const checkout = await senly.$api.checkout.sessions.create({
	body: {
		mode: "SUBSCRIPTION",
		customer_id: customer.id,
		line_items: [{ price_id: pro.id, quantity: 1 }],
		success_url: "/welcome",
		cancel_url: "/pricing",
	},
});
```

Below `lg` the columns stack (copy first, code second).

### 2. Why Senly (vitest.dev "Why Vitest" layout)

- Eyebrow: `Why Senly` with the Senly mark.
- Heading: **Mobile money finally has a billing standard.**
- Body: _Every team rebuilds checkout, renewals and receipts from scattered blog
  posts, and every rebuild misses something. Senly is the complete system, as a
  library you add to your app._

### 3. How it works (user's reference: numbered steps + phone on a dashed grid)

- Heading: **Charge once.** / _Unlock instantly._
- Left: three numbered steps. The active step's number is a filled orange
  circle and its paragraph is expanded; inactive steps show only their title
  with an outlined number. Steps are buttons in a list; activating one
  selects it.
  1. **Create a product and price.** _One-time, recurring or metered, in a
     single call or from Studio._
  2. **Send your customer to checkout.** _Share a link or start checkout from
     your app._
  3. **Customer pays, access unlocks.** _The moment payment clears, features,
     credits or downloads are granted, and a receipt is on its way._
- Right: a line-art phone (SVG/CSS, outline in `nickel`, screen one step
  lighter than the page) on a dashed grid (dashed `nickel` lines, ~80 px
  cells), lock screen with a large thin clock `9:41`, flashlight and camera
  buttons at the bottom. A notification card (rounded, slate surface, app
  icon tile with the Senly mark tinted neutral, app name, one line of text)
  shows for the active step:
  - Step 1: no notification.
  - Step 2: **Acme** · _Your Pro plan is ready. Tap to complete checkout._
  - Step 3: **Acme** · _Payment received. Pro is now active._
    The card enters with opacity + 8 px rise (250 ms).
- Autoplay: advances every 4 s while the section is in view; stops for good
  once the user clicks or focuses a step. Under reduced motion: no autoplay,
  step 3 shown, no transitions.
- Below `lg`: steps stack above the phone.

### 4. Every way you charge

- Eyebrow: `Billing`
- Heading: **Every way you charge.** / _One API, any pricing model._
- Six cards in a 3×2 grid (2 columns at `md`, 1 below `sm`), each a title +
  one line:
  - **One-time payments** — _Take a single payment and know the moment it lands._
  - **Subscriptions** — _Recurring plans with trials, upgrades, pauses and
    proration built in._
  - **Usage billing** — _Meter API calls, messages or compute and bill exactly
    what was used._
  - **Seats** — _Charge per seat and add or remove them as teams change._
  - **Invoices** — _Send invoices and collect them, with reminders before and
    after they're due._
  - **Entitlements** — _Unlock features, credits, license keys or downloads the
    moment payment clears._
- Checklist row under the grid (theme `.checkmark-list` style, inline):
  Payment links · Discounts · Refunds · Tax · Customer portal · Receipts.

### 5. Reliability

- Heading: **Every payment, accounted for.** / _Even when the network isn't._
- Body: _Customers are charged once, and every payment that goes through
  reaches you, even on a weak connection._
- Three points in a row with dividers (three columns from `lg`, stacked below):
  - **Charged once, every time** — _A double tap or a dropped connection never
    becomes a second charge._
  - **Late payments still count** — _Customers who pay after closing the page
    still get what they paid for._
  - **A full history of every change** — _Every payment, refund and plan change
    is recorded, so you can always answer "what happened?"_

### 6. Studio

- Eyebrow: `Studio`
- Heading: **See every customer, invoice and payment** / _without building a
  dashboard._
- Body: _Run one command and Studio opens your billing data in the browser.
  Browse usage, follow events as they happen and check every webhook
  delivery._
- Command chip: `npx senly-studio` with a copy button. Heading and body sit
  side by side from `xl`, stacked below; the screenshot frame is capped at
  `max-w-5xl` so it fits under the nav at 1440×900.
- Tabs: `Events` · `Webhooks` · `Usage` · `Command palette` (Events selected
  by default; the Usage view has little data), each showing one real Studio
  screenshot in a browser-chrome frame (window dots + URL-less bar).
- Screenshots: captured from the running Studio with fixture data, dark theme
  if Studio offers one (else light), 2× device scale, 1440×900 viewport,
  stored as WebP in `docs/public/home/studio-{usage,events,webhooks,palette}.webp`.
  Each screenshot's visible text must contain none of the copy-rule-1 terms
  and no internal table names or log internals; this is checked by scanning
  the page's `innerText` at capture time. Sources: `/meters`, `/events`,
  `/webhooks` (Endpoints tab), any page with the Ctrl+K palette open.
  Webhook endpoint descriptions containing "ledger" are excluded: use the
  Deliveries tab or crop.

### 7. Plugins (Fumapress "Everything is a plugin")

- Eyebrow: `Plugins`
- Heading: **Add what you need.** / _Write what you don't._
- Body: _Plugins add new abilities to Senly without forking it. Turn one on to
  see how little changes._
- Left: five toggle cards (2-column grid ≥ `sm`), each `<button aria-pressed>`
  with title, one line and a plus/check icon:
  - **Better Auth** — _Every signed-in user becomes a customer, automatically._
    → `betterAuth({ auth })`
  - **GitHub** — _Invite buyers to a private repository when they pay._ →
    `github({ clientId, clientSecret, token })`
  - **Discord** — _Grant server roles as part of a purchase._ →
    `discord({ clientId, clientSecret, botToken })`
  - **Slack** — _Open a shared channel with every new customer._ →
    `slack({ botToken })`
  - **Local testing** — _Test the full checkout on your laptop._ →
    `cloudflare()`
    Default on: Better Auth, GitHub.
- Right: code window `senly.ts`:

  ```text
  import { createSenly } from "@senly/core";
  import { betterAuth, github } from "@senly/core/plugins";

  export const senly = createSenly({
    appName: "Acme",
    database: pool,
    plugins: [
      betterAuth({ auth }),
      github({ clientId, clientSecret, token }),
    ],
  });
  ```

  One plugin call per line, so each toggled line can be highlighted.

  The import names and plugin lines follow the enabled set in the fixed order
  Better Auth, GitHub, Discord, Slack, Local testing (import names in that
  same order). With none enabled the plugins import line disappears and the
  array renders as `plugins: [],`. Newly added lines get a brief brand-tinted
  line highlight (600 ms; none under reduced motion).

- Footnote: _Need something custom? Write your own plugin, no fork required._
  No link until the docs have a Senly plugin guide.

### 8. Batteries included

- Eyebrow: `Batteries included`
- Heading: **Everything around billing,** / _already built._
- Six cells (vitest.dev feature-grid frame, 3×2 at `lg`, 2×3 at `md`, 1 col
  below), each: mono package label, title, one line:
  - `@senly/webhooks` **Webhooks** — _Hear about every change as it happens,
    and resend any event with one click._
  - `@senly/email` **Emails** — _Invoices, receipts and reminders, sent through
    the email provider you already use._
  - `@senly/schema` **Schema** — _Define your tables once in TypeScript and run
    them on Postgres or MySQL._
  - `@senly/ui` **UI components** — _Accessible React components for your
    billing screens, themed to your brand._
  - `@senly/core` **API reference** — _An up-to-date reference for your billing
    API, generated for you._
  - `@senly/core` **Agent payments** — _Let AI agents buy for your customers,
    within limits they approve._

### 9. Ownership

- Heading: **Your customers. Your database.** / _No cut of your revenue._
- Three columns (from `lg`, stacked below; heading left-aligned like every
  other section), each a mono label and three short lines:
  - `Instead of a billing service` — _Customers, invoices and payments live in
    your database._ · _No fee on any payment._ · _Runs wherever you host._
  - `Instead of building it yourself` — _Renewals, refunds and late payments
    are already handled._ · _Custom rules become a plugin, not a fork._ ·
    _Billing stops being a system your team maintains._
  - `Instead of a payments-only library` — _Subscriptions, invoices, seats and
    entitlements, not just a charge._ · _Fully typed, so mistakes show up in
    your editor._ · _Works with the framework you already use._

### 10. Open source band (replaces the Vitest sponsors block)

- Heading: **Free and open source.** / _MIT licensed._
- Button: `Star on GitHub` → repo.

### 11. Closing call to action (theme `Footer` component)

- heading `Start billing this afternoon.`
- subheading `Install Senly, create a price and open your first checkout.`
- button `Read the guide` → `/guide/`

## Site chrome (shared, visible on the homepage)

- `docs/index.md` frontmatter: `title: Senly`, `titleTemplate: Billing
infrastructure for mobile money`, keep `layout: home`, `theme: dark`.
- `docs/.vitepress/meta.ts`: name `Senly`, description `Billing infrastructure
for mobile money.`, `ogUrl` `https://senly.app/`, `ogImage`
  `${ogUrl}og-senly.png`, github `https://github.com/selemondev/senly`,
  releases `…/releases`, contributing `…/blob/main/CONTRIBUTING.md`; remove
  discord/bluesky/mastodon exports and every consumer of them; remove the
  unused Readex Pro font preload if nothing uses it.
- `docs/.vitepress/config.ts`:
  - nav: `Guides` `/guide/`, `API` `/api/test`, `Config` `/config/`. Remove
    Blog and the version dropdown.
  - socialLinks: GitHub only.
  - footer nav: column `Senly` (Guides, API, Config); column `Resources`
    (GitHub, Releases, `Report a vulnerability` →
    `https://github.com/selemondev/senly/security/advisories/new`). No
    versions column. Social: GitHub. Copyright `© 2026 Senly contributors.
MIT licensed.`
  - head: keywords `senly, billing, mobile money, payments, subscriptions,
usage billing, typescript`; og:description from meta; og:url/og:image from
    meta; remove the Mastodon `rel=me` link.
  - editLink → `https://github.com/selemondev/senly/edit/dev/docs/:path`.
  - remove `carbonAds` and the `zh` locale.
- `docs/.vitepress/sponsors.ts`: delete if nothing else imports it.
- OG image `docs/public/og-senly.png`, 1200×630, captured from the finished
  hero (logo + H1 + subcopy on the page background).

## Files

- New: `docs/.vitepress/theme/home/` — one `.vue` file per section above plus
  shared `SectionHeading.vue`, `CodeWindow.vue`, `InstallTabs.vue`,
  `PhoneMockup.vue`; `home.data.ts` (VitePress build-time data loader that
  highlights the code with Shiki).
- Changed: `docs/.vitepress/theme/Home.vue` (composition only),
  `docs/index.md`, `docs/.vitepress/config.ts`, `docs/.vitepress/meta.ts`,
  `docs/package.json` (adds `shiki`).
- Removed: `docs/.vitepress/theme/{Hero,Intro,FeatureGrid}.vue`.
- Assets: `docs/public/home/studio-*.webp`, `docs/public/og-senly.png`.

## Verification

- Drive the dev server (`bunx vitepress dev --host 127.0.0.1 --port 3334` in
  `docs/`) at 360, 768, 1024, 1440: no page horizontal scroll, section
  bounding boxes non-zero, no overlapping columns, code windows scroll
  internally.
- Keyboard: tab order through hero buttons, install tabs (arrow keys), steps,
  Studio tabs, plugin toggles; focus ring visible; `aria-*` states update.
- Copy scan: page `innerText`, all `alt` text and all screenshot captures
  contain no copy-rule-1 term, no rule-2 internal term, no "Vitest", "Vite"
  (except none expected), "VoidZero" or "Jest".
- Reduced motion (`prefers-reduced-motion: reduce` emulated): no autoplay, no
  transitions.
- `bun run --cwd docs build-no-prefetch` succeeds.
- A separate reviewer agent reviews the branch diff.
