# Docs landing v2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Rebuild the Senly docs site on Fumapress with a landing page whose every battery is a living, framed showcase, and make the flat SDK calls shown on it real.

**Architecture:** New workspace `apps/docs` (`@senly/docs`, Fumapress static mode, React 19.3, Tailwind v4). Landing page = `src/pages/index.tsx` composing one component per section from `src/components/landing/`. Shared primitives (section template, two-tone heading, code window with build-time Shiki, tabs with autoplay progress, command chip, one-at-a-time playback coordinator) live in `src/components/landing/kit/`. Code samples are real `.ts` files in `apps/docs/snippets/`, type-checked and rendered verbatim. SDK change ships separately in `packages/senly` and `packages/redis`.

**Tech Stack:** Fumapress 1.5, Fumadocs, Waku, React 19.3, Tailwind v4, `motion`, `@rive-app/react-canvas`, Shiki, `geist` fonts, Inter, `@senly/ui`, bun, turbo.

**Spec:** `docs/superpowers/specs/2026-10-03-docs-landing-v2-design.md` (all copy verbatim from there; copy rules from `2026-10-03-docs-landing-page-design.md` still bind).

## Global Constraints

- Copy rules + Laws-of-UX acceptance rules in the spec are binding.
- Forbidden anywhere user-visible: M-Pesa, Mpesa, Daraja, Safaricom, STK, Paybill, Till, KES, KSh, shilling, Kenya, KRA, +254, idempotency, rate limit, queue, ledger, reconcil, callback, Vitest, VoidZero, Jest.
- No VoidZero theme assets or fonts anywhere in `apps/docs`.
- Brand: `#ff5800` accent (light-mode text uses `#c24300`), dark page `#131316`-family from `@senly/ui` tokens; Geist (display), Geist Mono (code), Inter (body).
- Motion: only `transform`, `opacity`, `color`, `background-color`, `border-color`, `filter`; ≤ 600 ms per transition; looping visuals pause off-screen; `prefers-reduced-motion: reduce` → static finished frame, no autoplay.
- Works at 320/360/768/1024/1440 without page horizontal scroll.
- Comments: default none. No subagents. No git writes by task agents; the orchestrator commits.

## Waves

- **Wave A (parallel):** Task 1 SDK (own worktree/branch), Task 2 scaffold + kit (main checkout, branch `feat/docs-fumapress`), Task 3 Rive hub (scratch output).
- **Wave B (parallel, after Task 2):** Tasks 4–10 sections + Quickstart, one owner per file set.
- **Wave C:** Task 11 remove VitePress `docs/` (keep `docs/superpowers/**`) and rewire root scripts, turbo, knip, CI.
- **Wave D:** verification agents + reviewers in parallel; PRs (SDK first), merge, https preview.

## Shared contracts (produced by Task 2)

```ts
// apps/docs/src/components/landing/kit/index.ts
export function Section(props: {
	id: string;
	label: string;
	title: string;
	continuation?: string;
	lede: string;
	action: { label: string; href: string };
	children: React.ReactNode;
	wide?: boolean;
}): JSX.Element; // same template for every battery
export function CodeWindow(props: {
	files: { name: string; code: string; lang?: "ts" | "tsx" | "sql" | "bash" }[];
	defaultFile?: string;
	label: string;
	highlightLines?: number[];
}): JSX.Element; // server-highlighted via Shiki at build time; tabs when files.length > 1
export function CommandChip(props: {
	command: string;
	label: string;
}): JSX.Element; // copy button, "Copied"/"Copy failed" live region
export function AutoTabs<T extends string>(props: {
	tabs: { id: T; label: string }[];
	durationMs?: number;
	render: (id: T) => React.ReactNode;
	label: string;
}): JSX.Element; // WAI-ARIA tabs + autoplay progress bar, stops on interaction, static under reduced motion
export function usePlayback(ref: React.RefObject<Element>): {
	active: boolean;
	reduced: boolean;
}; // true only while this element is the most-visible section on screen; one active at a time page-wide
export function Frame(props: {
	title?: string;
	children: React.ReactNode;
	className?: string;
}): JSX.Element; // the shared framed-visual surface (radius, border, header dots)
```

Snippets: `apps/docs/snippets/{db,auth,billing,checkout,webhook,schema}.ts` — exact text in the spec; imported as raw strings (`?raw` or a build-time loader) by the hero/sections.

## Tasks

1. **SDK flat calls** — `packages/senly` (flat wrapper `src/init/base.ts`, flat types `src/types/payment.ts`), `packages/redis` (`ioRedisAdapter` client type). Test-first per spec "SDK change". Run the package tests + typecheck.
2. **Scaffold + kit** — `bunx create-fumapress apps/docs` (static mode, bun), package name `@senly/docs`, scripts `dev`/`build`/`start`/`check-types`; Tailwind v4 + `@senly/ui` tokens mapped onto `--color-fd-*`; fonts (Geist, Geist Mono, Inter); home layout with nav (Docs, GitHub) and footer (Docs, GitHub, Releases, Report a vulnerability, copyright); kit components above; snippets folder with all six files type-checking (checkout.ts may fail until Task 1 merges — mark it in a separate tsconfig include and report); index page composing placeholder sections in order; copy `docs/public/home/studio-*.webp` → `apps/docs/public/home/`; OG via Fumapress OG plugin or `og-senly.png` regenerated later; link validation on; search on; llms on.
3. **Rive hub** — author `plugins-hub.riv` via Rive CLI + RML: centre core tile, five plugin tiles that slide/snap in on boolean inputs (`betterAuth`, `github`, `discord`, `slack`, `local`), idle glow loop; no text inside the art (labels are HTML overlays); output to `/tmp/rive-out/` with a README of artboard, state machine and input names.
4. **Hero** — `landing/hero.tsx` + `landing/hero-texture.tsx` (WebGL shader, CSS fallback, pause off-screen/reduced motion) + code window with `checkout.ts` · `billing.ts` · `auth.ts` · `db.ts` tabs + install tabs.
5. **Billing** — `landing/billing/*.tsx`: AutoTabs with four animated mocks (One-time + phone, Subscriptions, Usage, Seats).
6. **Webhooks** — `landing/webhooks.tsx` (timeline + replay + `webhook.ts` snippet).
7. **Emails + Schema** — `landing/emails.tsx` (assembling email + inbox + provider tiles rewriting one config line), `landing/schema.tsx` (typewriter + SQL from the real engine at build time + Postgres/MySQL toggle).
8. **UI components** — `landing/ui-components.tsx` (live `@senly/ui` bento with scoped light/dark toggle).
9. **Plugins** — `landing/plugins.tsx` (Rive hub from Task 3 + toggles + code window).
10. **Studio + Closing + Quickstart** — `landing/studio.tsx` (terminal → window tour), `landing/closing.tsx`, `content/docs/index.mdx` Quickstart.
11. **Remove VitePress** — delete `docs/` except `docs/superpowers/**`; root `package.json` scripts/workspaces/catalog, `turbo.json` outputs, `knip.jsonc`, CI; `bun install`.
