# Docs landing page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the Vitest placeholder homepage in `docs/` with the Senly landing page specified in the spec.

**Architecture:** One Vue SFC per page section under `docs/.vitepress/theme/home/`, composed by `docs/.vitepress/theme/Home.vue`. Code samples are highlighted at build time by a VitePress data loader (`home.data.ts`, Shiki `github-dark`) and rendered by one shared `CodeWindow.vue`. Styling uses the VoidZero theme's Tailwind v4 tokens and marketing classes (`.wrapper`, `.wrapper--ticks`, `.button`, `.button--primary`); no new CSS framework.

**Tech Stack:** VitePress 2.0.0-alpha.19, Vue 3 SFC (`<script setup lang="ts">`), Tailwind v4 via `@voidzero-dev/vitepress-theme`, Shiki 4.4.3, Bun.

**Spec:** `docs/superpowers/specs/2026-10-03-docs-landing-page-design.md`. It holds every string of copy; copy is taken from it verbatim.

## Global Constraints

- Copy rules 1–6 of the spec bind every string, `alt`, `aria-label`, code comment and screenshot. Forbidden terms (case-insensitive): `M-Pesa`, `Mpesa`, `Daraja`, `Safaricom`, `STK`, `Paybill`, `Till`, `KES`, `KSh`, `Ksh`, `shilling`, `Kenya`, `KRA`, `+254`, `idempotency`, `rate limit`, `queue`, `ledger`, `reconcil`, `callback`, `Vitest`, `VoidZero`, `Jest`.
- Dark only; homepage keeps `theme: dark` frontmatter.
- Accent color only `var(--color-brand)`; theme palette tokens only (`white`, `grey`, `nickel`, `primary`, `midnight`, `slate`, `stroke`); the default Tailwind palette does not exist (no `red-500`, `zinc-800`…). Arbitrary values allowed for one-off hex surfaces.
- New `.vue` files live under `docs/.vitepress/theme/` (Tailwind only scans `./**/*.vue` there).
- Works at 320, 360, 768, 1024, 1440 px with `document.documentElement.scrollWidth <= innerWidth`.
- Motion: named transition properties only (`opacity`, `transform`, `background-color`, `border-color`, `color`), ≤ 300 ms, disabled under `@media (prefers-reduced-motion: reduce)`.
- Focus: `:focus-visible` → `outline: 2px solid var(--color-brand); outline-offset: 2px`.
- No subagents, no commits, no `git` writes by task agents; the orchestrator commits.
- Dev server: `bunx vitepress dev --host 127.0.0.1 --port 3334` in `docs/` is already running as service `docs-dev2`; HMR picks up edits. Do not start a second one on the same port.
- Comments: default to none; only non-obvious why.

---

## Shared interfaces (produced by Task 1, consumed by Tasks 2–7)

```ts
// docs/.vitepress/theme/home/home.data.ts
export interface Token {
	content: string;
	color?: string;
}
export type CodeLine = Token[];
export type PluginId =
	"betterAuth" | "github" | "discord" | "slack" | "cloudflare";
export const PLUGIN_ORDER: PluginId[] = [
	"betterAuth",
	"github",
	"discord",
	"slack",
	"cloudflare",
];

export interface HomeData {
	hero: CodeLine[]; // spec §1 snippet, one entry per line
	playground: {
		coreImport: CodeLine; // import { createSenly } from "@senly/core";
		pluginImport: {
			// import { <names> } from "@senly/core/plugins";
			prefix: CodeLine; // tokens of `import { `
			nameColor: string; // color of an imported identifier
			separator: Token; // `, ` token
			suffix: CodeLine; // tokens of ` } from "@senly/core/plugins";`
		};
		beforePlugins: CodeLine[]; // blank line, `export const senly = createSenly({`, `  appName: "Acme",`, `  database: pool,`
		pluginsOpen: CodeLine; // `  plugins: [`
		pluginsEmpty: CodeLine; // `  plugins: [],`
		pluginCalls: Record<PluginId, CodeLine>; // `    betterAuth({ auth }),` etc. (4-space indent, trailing comma)
		pluginsClose: CodeLine; // `  ],`
		tail: CodeLine[]; // `});`
	};
}
declare const data: HomeData;
export { data };
```

```vue
<!-- docs/.vitepress/theme/home/CodeWindow.vue -->
props: { filename: string; lines: CodeLine[]; flash?: number[] } // flash =
0-based line indexes to briefly tint
```

```vue
<!-- docs/.vitepress/theme/home/SectionHeading.vue -->
props: { eyebrow?: string; title: string; continuation?: string; lede?: string;
level?: 1 | 2 | 3; // default 2 align?: "left" | "center"; // default "left"
stacked?: boolean; // default true: continuation on its own line }
```

Section components (default export, no props): `HomeHero`, `WhySenly`, `HowItWorks`, `ChargeModels`, `Reliability`, `StudioShowcase`, `PluginPlayground`, `Batteries`, `Ownership`, `OpenSource`, all in `docs/.vitepress/theme/home/<Name>.vue`.

---

### Task 1: Foundation

**Files:**

- Modify: `docs/package.json` (add `"shiki": "^4.4.3"` to devDependencies; run `bun install` at repo root)
- Create: `docs/.vitepress/theme/home/home.data.ts`, `CodeWindow.vue`, `SectionHeading.vue`
- Create: one file per section name above containing only `<template><section class="wrapper wrapper--ticks border-t" /></template>` (replaced by Tasks 2–7)
- Modify: `docs/.vitepress/theme/Home.vue` (composition only), `docs/index.md` (frontmatter per spec "Site chrome")
- Delete: `docs/.vitepress/theme/{Hero,Intro,FeatureGrid}.vue`

- [ ] Step 1: `home.data.ts` uses VitePress `defineLoader` with `load()` calling Shiki `createHighlighter({ themes: ["github-dark"], langs: ["ts"] })` then `codeToTokens(code, { lang: "ts", theme: "github-dark" })`, mapping tokens to `{ content, color }`. Hero code is the spec §1 snippet verbatim. Playground lines derived by tokenizing the full spec §7 snippet with all five plugins and slicing; `pluginImport` pieces derived from the tokens of `import { betterAuth, github, discord, slack, cloudflare } from "@senly/core/plugins";`. Serialized `data` must stay under 12 KB.
- [ ] Step 2: `CodeWindow.vue`: rounded-xl frame, `border border-nickel`, surface `bg-[#0e0e12]`, header bar (three 10px dots in `bg-nickel`, filename centered, `font-mono text-xs text-grey`), body `<pre class="overflow-x-auto">` with one row per line: line number column (`text-grey/60`, tabular, right aligned, `select-none`, `aria-hidden`) and tokens as `<span :style="{ color }">`. Font `font-mono text-[13px] leading-6`. Lines in `flash` get `background-color: color-mix(in srgb, var(--color-brand) 14%, transparent)` fading out over 600 ms (no fade under reduced motion). The `<pre>` gets `tabindex="0"` and `aria-label="<filename> code sample"` so keyboard users can scroll it.
- [ ] Step 3: `SectionHeading.vue`: eyebrow `p.font-mono.text-xs.uppercase.tracking-wide.text-grey`; heading element `h{level}` containing `<span class="text-white">{title}</span>` and, if `continuation`, `<span class="text-grey" :class="stacked ? 'block' : ''">{continuation}</span>` (one space between when inline); `lede` as `p.text-white/70.max-w-xl.text-pretty`. `text-balance` on the heading. `align="center"` centers everything and `mx-auto`s the lede.
- [ ] Step 4: `Home.vue` renders in order: `HomeHero`, `WhySenly`, `HowItWorks`, `ChargeModels`, `Reliability`, `StudioShowcase`, `PluginPlayground`, `Batteries`, `Ownership`, `OpenSource`, theme `Spacer` (`@components/shared/Spacer.vue`), theme `Footer` (`@components/oss/Footer.vue`) with spec §11 props. No Sponsors.
- [ ] Step 5: Verify: open `http://127.0.0.1:3334/` in a browser tab; page renders header + footer CTA with no console errors; temporarily render `<CodeWindow filename="senly.ts" :lines="data.hero" />` in a scratch way only to confirm highlighting then remove it.

---

### Task 2: Hero + install tabs

**Files:** Create/replace `home/HomeHero.vue`, create `home/InstallTabs.vue`.

- [ ] Layout like the old Vitest hero: `wrapper wrapper--ticks grid lg:grid-cols-2 lg:divide-x divide-nickel`. Left: `SectionHeading level=1` (title only = spec H1) + subcopy + buttons (`.button.button--primary` "Get started", `.button` "View on GitHub") + `InstallTabs`. Right: `min-h-[22rem] sm:min-h-[30rem]`, background `url("@assets/rolldown/hero-background.jpg") center/cover`, `CodeWindow filename="senly.ts" :lines="data.hero"` inset (`pl-6 sm:pl-12 py-8 sm:py-14`, the window bleeding off the right edge like vitest.dev's terminal is acceptable only if no page scroll results; otherwise contain it).
- [ ] `InstallTabs.vue`: WAI-ARIA tabs (`role="tablist"`, `role="tab"` buttons with `aria-selected`/`aria-controls`, ArrowLeft/ArrowRight/Home/End move selection, roving `tabindex`), panel shows `$ <command>` in mono with the `$` `aria-hidden` and `select-none`; copy button per spec. Persist selection in `localStorage["senly-pm"]`, read in `onMounted` (SSR-safe).
- [ ] Copy verbatim from spec §1. Acceptance: at 360px the hero stacks, code window scrolls internally, no page overflow; copy button puts `bun add @senly/core` on the clipboard when bun is selected.

### Task 3: Why Senly + How it works + phone

**Files:** replace `home/WhySenly.vue`, `home/HowItWorks.vue`; create `home/PhoneMockup.vue`.

- [ ] `WhySenly`: old Intro layout (two columns at `lg`, eyebrow row with `../assets/senly-mark.svg` at `size-5`), spec §2 copy, link button.
- [ ] `PhoneMockup.vue` props `{ notification: { app: string; text: string } | null }`. Pure HTML/CSS (or inline SVG): ~280×560 px at `lg`, scales down to fit `min(100%, 280px)` width with fixed aspect ratio; rounded outline (`border-2 border-nickel`, radius ~44px), screen surface `bg-[#1c1d24]`, dynamic-island pill, side buttons as small outline rectangles, clock `9:41` in `font-heading` thin/large `text-white/40`, two round outline buttons at the bottom with flashlight/camera glyphs (`aria-hidden`). Notification card: `bg-[#26272f]` rounded-2xl, 40px icon tile (Senly mark, neutral tint), app name `text-white text-sm font-medium`, text `text-white/70 text-[13px]`; enter transition per spec. The whole phone is `role="img"` with `aria-label` describing the current notification (or "Phone lock screen" when none).
- [ ] `HowItWorks`: two columns at `lg` (steps left, phone right on a dashed grid panel: `background-image` of dashed `nickel` lines at 80px or SVG pattern). Steps per spec §3 as an ordered list of buttons, active state per spec, autoplay per spec using `IntersectionObserver` + `setInterval`, cleaned up on unmount; stops permanently on user `click`/`focus`. Reduced motion: `matchMedia('(prefers-reduced-motion: reduce)')` → step 3, no autoplay.

### Task 4: Every way you charge + Reliability

**Files:** replace `home/ChargeModels.vue`, `home/Reliability.vue`.

- [ ] `ChargeModels`: heading block padded like Intro; grid `sm:grid-cols-2 lg:grid-cols-3` with `divide`/borders in `nickel` forming cells inside the wrapper (vitest.dev feature-grid look, `p-5 sm:p-10` per cell), each cell a small orange-stroked inline SVG icon (`aria-hidden`, 20px, `stroke="var(--color-brand)"`), `h3`-styled title (`text-white text-lg`), one line `text-white/70`. Checklist row below in its own `border-t` strip using `.checkmark-list` or an inline flex-wrap list with check glyphs.
- [ ] `Reliability`: `SectionHeading` + body left/top, three points in a `md:grid-cols-3` row with `md:divide-x divide-nickel`.

### Task 5: Studio showcase + screenshots

**Files:** replace `home/StudioShowcase.vue`; create `docs/public/home/studio-{usage,events,webhooks,palette}.webp`.

- [ ] Capture: Studio dev UI runs at `http://localhost:4400/` paired via the connector at `127.0.0.1:4983`; pairing URL fragment is in service `studio-connector` output (`read proc://studio-connector`). Open with the browser prelude at viewport 1440×900, deviceScaleFactor 2. Try Studio's Settings (gear, bottom-left) for a dark theme; use it if present. Routes: `/meters`, `/events`, `/webhooks` (use the Deliveries tab if endpoint descriptions mention "ledger"), and the command palette (press Ctrl+K on `/meters`). Before each capture, scan `document.body.innerText` for every Global-Constraints forbidden term; abort that capture if any hit. Save as WebP (quality ~85) ≤ 250 KB each.
- [ ] Component: `SectionHeading` + body + command chip (`npx senly-studio`, copy button `aria-label="Copy Studio command"`), then WAI-ARIA tabs (same keyboard contract as InstallTabs) above a browser-frame (`rounded-xl border border-nickel`, top bar with three dots) holding the active screenshot `<img width height loading="lazy" decoding="async" alt="…">` (alt describes the screen in product terms, e.g. "Senly Studio showing usage meters for SMS sent and API calls"). Reserve aspect ratio to avoid layout shift. Frame spans the wrapper width with `px-5 sm:px-10` and sits on the orange artwork strip like vitest.dev's watch-mode cell (optional).

### Task 6: Plugin playground

**Files:** replace `home/PluginPlayground.vue`.

- [ ] `lg:grid-cols-2`: left `SectionHeading` + body + toggle grid (`sm:grid-cols-2`) of `<button type="button" :aria-pressed>` cards (rounded-xl `border-nickel`, pressed = `border-(--color-brand)` + check icon, unpressed = plus icon; title `text-white`, line `text-white/70 text-sm`); right `CodeWindow filename="senly.ts"` built from `data.playground` per spec §7 rules, passing `flash` with the indexes of lines added by the last toggle. Footnote + link under the toggles.
- [ ] Composition logic as a pure exported function in the SFC's `<script lang="ts">` block or a sibling `home/playground.ts`: `buildPlaygroundLines(pg: HomeData["playground"], enabled: ReadonlySet<PluginId>): CodeLine[]` — order fixed by `PLUGIN_ORDER`, import line omitted when empty, `pluginsEmpty` when empty.
- [ ] Acceptance: all 32 combinations render syntactically valid TS (verify by joining token contents for each combination and running it through `bunx tsc --noEmit` is NOT required; instead assert with a throwaway script that each combination's text matches the expected string built by plain string concatenation).

### Task 7: Batteries + Ownership + Open source

**Files:** replace `home/Batteries.vue`, `home/Ownership.vue`, `home/OpenSource.vue`.

- [ ] `Batteries`: heading block, then `md:grid-cols-2 lg:grid-cols-3` cell grid like ChargeModels (cells: mono package label `text-(--color-brand) text-xs`, title, one line).
- [ ] `Ownership`: centered two-tone `SectionHeading`, then `md:grid-cols-3 md:divide-x divide-nickel` columns, mono labels, lists with check glyphs.
- [ ] `OpenSource`: one band: two-tone heading left, `Star on GitHub` `.button` right (stacked below `md`), GitHub glyph `aria-hidden`.

### Task 8: Site chrome

**Files:** `docs/.vitepress/config.ts`, `docs/.vitepress/meta.ts`, `docs/.vitepress/scripts/transformHead.ts`, `docs/.vitepress/scripts/pwa.ts` (only where they consume removed meta exports), `docs/.vitepress/sponsors.ts` (delete if unused after Task 1).

- [ ] Apply spec "Site chrome" exactly. Keep `vitestName`-style export names only if renaming would touch files outside this list; prefer renaming to `senlyName`, `senlyDescription` with every consumer updated (grep the whole `docs/` tree, excluding `superpowers/` and `.vitepress/dist`).
- [ ] Acceptance: homepage header shows Guides/API/Config + GitHub icon only, no language switcher, no version dropdown; footer shows the two columns + copyright; `<head>` has the new title/description/og tags (check via `document.head` in the browser); `/guide/` still renders.

### Task 9: OG image, verification, review (orchestrator-run, parallel agents)

- [ ] OG image: capture 1200×630 of the hero left column region over the page background into `docs/public/og-senly.png`.
- [ ] Verification agents per spec "Verification", each owning a surface, reporting DOM measurements, verbatim strings, and keyboard results.
- [ ] `bun run --cwd docs build-no-prefetch` succeeds.
- [ ] Separate reviewer agent on the full branch diff.
