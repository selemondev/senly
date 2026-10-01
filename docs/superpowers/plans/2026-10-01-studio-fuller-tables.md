# Studio Fuller Tables Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every Studio domain list shows 18+ rows at 1440×900 with the columns a reader scans. All 14 lists are built from one column model, and the polish defects the audits measured are fixed.

**Architecture:**

- **Wave 1** lands the shared layer, as six disjoint tasks:
  - a `@senly/ui` Table density and sticky-column variant;
  - pure helpers in `ui/src/lib`;
  - shared list components plus the `domain.css` foundation;
  - lane summary fields and the fixture;
  - shell polish;
  - database explorer polish.
- **Wave 2** migrates the surfaces onto that layer in 12 disjoint tasks: billing, catalog, payments and activity, split per resource.
- **Wave 3** deletes the CSS the migrations orphaned and runs the full acceptance pass.

**Tech Stack:** React 19, TanStack Router, TanStack Query, zod 4, `@senly/ui` (Base UI), Vitest, Bun, PostgreSQL 16 through the Senly adapter, Docker-gated integration tests.

**Spec:** `docs/superpowers/specs/2026-10-01-studio-fuller-tables-design.md`. Executors read the spec section each task cites; the spec holds the full column tables and the measured baselines.

## Global Constraints

- **Worktree:** `/home/selemondev/Work/senly-wt/tables`, branch `feat/studio-fuller-tables`.
  - Use absolute paths under this worktree for every read, edit and command.
  - Relative paths resolve to the main checkout `/home/selemondev/Work/senly`, which is the wrong tree.
- **Rules:** read `.omp/rules/interface-craft.md` before any UI or CSS change. Laws of UX govern every layout decision (spec "Laws applied").
- **CSS:** page CSS places components and never overrides a component's colour, border, radius, padding, font or shadow (§1). The one sanctioned colour layer is `.domain-status[data-tone]`. Colours come from `--senly-*` tokens only.
- **Page sizes:** `PAGE_SIZES = [25, 50, 100]`, default 50 (`DOMAIN_LIST_LIMIT_DEFAULT`, `CUSTOMERS_LIMIT_DEFAULT`), max 100.
- **Breakpoints:**
  - Row heights: compact rows 36px, compact header 32px; the database grid stays at 32px rows.
  - Priority hiding: `@container (width < 56rem)` hides P3, `@container (width < 40rem)` hides P2.
- **Time format:** "Jan 4, 5:02 PM" in the current year, "Jan 4, 2025" otherwise. The `title` is the full local date-time with zone, then " · ", then ISO. Always use `<TimeCell>` in list and related tables.
- **Status tones:**
  - positive: SUCCEEDED, COMPLETED, COMPLETE, ACTIVE, PAID, TRIALING;
  - negative: FAILED, UNPAID, UNCOLLECTIBLE;
  - warning: REQUIRES_ACTION, PAST_DUE, INCOMPLETE, RETRYING;
  - neutral: everything else, CANCELED included.
- **Copy:**
  - "Status" is the header of every status column;
  - status filters are `aria-label="Filter by status"`, with a first option of "All statuses";
  - Create buttons start with "Create";
  - empty filtered states come from `emptyFilterCopy` and offer "Clear filters";
  - curly quotes “ ” and `…`, never `...`.
- **Primary link:** the row's `.domain-rows__link` always sits in a priority-1 column.
- **Tests:** keep only a test a plausible bug would fail:
  - pure helpers;
  - lane mapping and aggregates (integration against real PostgreSQL, Docker-gated through `integrationUnavailableReason()`);
  - tests the change makes wrong are fixed or deleted.

  No new browser test suites; UI is verified by driving the running app with the Measurement kit below. Never test wiring, copies, class names or forwarding.

- **Commands, from the worktree root:**
  - one test file: `bunx vitest run <path>`;
  - typecheck, run once per wave by the orchestrator: `bun run --cwd packages/studio check-types`, `bun run --cwd packages/ui check-types`, `bun run --cwd apps/studio-fixture check-types`;
  - lint, also once per wave: `bunx oxlint packages/studio packages/ui apps/studio-fixture`.

  Executors run only the scoped test files their task names; they never run project-wide builds, lint or suites mid-wave.

- **Commits:**
  - conventional style, e.g. `feat(studio): …`, `fix(ui): …`;
  - the body says why in 1–3 sentences, wrapped at 100;
  - never mention plans, specs, tasks, waves, audits or `docs/superpowers`.
- **The git index is shared:** before `git commit`, ask Main for "index granted" (`write agent://Main`), then commit only the files your task owns.
- **File ownership:** every file belongs to exactly one task per wave (table below). A task that needs a change in a file it does not own messages Main with the exact change; it never edits the file.
  - Shared hot files have fixed owners: `routes/domain.css` (Task 3 in wave 1, Task 19 in wave 3, nobody in wave 2), `src/router.tsx` (Task 5), and `lanes/domain/contract.ts`, `read.ts` and `index.ts` (Task 4).
  - In wave 2, CSS requests are queued for Task 19 unless Main judges one blocking.
- **Intra-wave dependencies:** Tasks 3, 5 and 6 import from Task 2. They write their own files first and run their scoped tests only after Main reports "Task 2 landed". Wave 2 starts only after the wave 1 verification passes.

### List page contract (every wave 2 list follows this shape)

Search schema (`routes/<resource>/search.ts`):

```ts
import * as z from "zod";

import { DOMAIN_LIST_LIMIT_DEFAULT } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields, pageSizeField } from "../../lib/cursor-pager";

export const xSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	// the resource's own filters, each healing with `.catch(undefined)`
});
export type XSearch = z.infer<typeof xSearchSchema>;
export const initialXSearch: XSearch = { limit: DOMAIN_LIST_LIMIT_DEFAULT };
```

The local `export const PAGE_SIZES` is deleted, along with every import of it.

Page (`routes/<resource>/list.tsx`):

```tsx
const X_COLUMNS: ReadonlyArray<DomainColumn<XRow>> = [
	/* the task's column array */
];

export const XListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const query = useMemo(() => xQueryFromSearch(search), [search]);
	const list = useXList(client, query);
	const setSearch = (patch: Partial<XSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};
	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const rowsRef = useListHotkeys({/* unchanged arguments */});
	const filters: ListFilter[] = [
		/* active filters, display labels and names only */
	];
	const filtered = emptyFilterCopy("xs", filters);
	const clearFilters = (): void =>
		setSearch({ /* every filter undefined */ ...firstPage });

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Xs</h1>
				</div>
				<div className="domain-list__tools">
					{/* filters, search, refresh */}
				</div>
				<div className="domain-list__primary">
					{/* the one Create button, if any */}
				</div>
			</div>
			{list.error !== null ? (
				<DomainErrorPanel
					error={list.error}
					onRetry={() => void list.refetch()}
				>
					{filtered === null ? null : (
						<Button variant="outline" size="sm" onClick={clearFilters}>
							Clear filters
						</Button>
					)}
				</DomainErrorPanel>
			) : (
				<>
					<DomainListTable
						label="Xs"
						columns={X_COLUMNS}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						rowsRef={rowsRef}
						empty={
							filtered === null ? (
								<DomainEmpty
									title="No xs yet"
									body="Xs appear here as soon as your app creates them."
								/>
							) : (
								<DomainEmpty
									title={filtered.title}
									body={filtered.body}
									action={
										<Button variant="outline" size="sm" onClick={clearFilters}>
											{filtered.action}
										</Button>
									}
								/>
							)
						}
					/>
					<DomainPager
						pager={pager}
						limit={search.limit}
						noun="Xs"
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
		</div>
	);
};
```

Imports for that page: `DomainListTable`, `DomainEmpty` (`../../components/domain-list-table`), `DomainPager` (`../../components/domain-pager`), `DomainColumn` (`../../components/domain-columns`), `emptyFilterCopy` and `ListFilter` (`../../lib/empty-filter-copy`), `cursorPager` and `firstPage` (`../../lib/cursor-pager`).

Delete each page's own `SKELETON_ROWS`, `HEADERS`, skeleton rows, empty row, row `onClick`, pager JSX and the `Badge` count when the page had none before. Keep the existing hotkeys, search box, error panel and write dialogs.

### Measurement kit (wave verifications and Task 19)

Open the app with the `browser` prelude in Eval:

- **Dev UI:** `bun run dev:ui` in `packages/studio`, port 4400.
- **Fixture:** in `apps/studio-fixture` run `bun run up && bun run seed`, then from the root `bunx senly-studio ./apps/studio-fixture/src/senly.ts --dev-ui --no-open` and open its "Dev UI pairing" URL.

Switch theme with the app's own `Ctrl+Shift+L`. Paste these into `tab.evaluate`:

```js
const measureList = () => {
	const c = document.querySelector(".domain-rows .senly-table__container");
	if (c === null) return null;
	const head = c.querySelector("thead")?.getBoundingClientRect().height ?? 0;
	const row = c.querySelector(
		"tbody tr.domain-rows__row:not(.domain-rows__row--empty)",
	);
	const rowHeight = row?.getBoundingClientRect().height ?? 0;
	const pager = document
		.querySelector(".domain-pager")
		?.getBoundingClientRect();
	const last = c.querySelector("tbody tr:last-child")?.getBoundingClientRect();
	return {
		pageOverflow: document.documentElement.scrollWidth - innerWidth,
		tableHidden: c.scrollWidth - c.clientWidth,
		containerWidth: c.clientWidth,
		rowHeight,
		rowsVisible:
			rowHeight > 0 ? Math.floor((c.clientHeight - head) / rowHeight) : 0,
		lastRowToPager: pager && last ? Math.round(pager.top - last.bottom) : null,
		visibleHeaders: [...c.querySelectorAll("thead th")]
			.filter((th) => getComputedStyle(th).display !== "none")
			.map((th) => th.textContent.trim()),
	};
};

const toRgba = (value) => {
	let m = value.match(/^rgba?\(([^)]+)\)$/);
	if (m) {
		const p = m[1]
			.split(/[\s,/]+/)
			.filter(Boolean)
			.map(Number);
		return [p[0], p[1], p[2], p[3] ?? 1];
	}
	m = value.match(/^color\(srgb ([^)]+)\)$/);
	if (m) {
		const p = m[1]
			.split(/[\s/]+/)
			.filter(Boolean)
			.map(Number);
		return [p[0] * 255, p[1] * 255, p[2] * 255, p[3] ?? 1];
	}
	throw new Error(`unparsed color ${value}`);
};
const effectiveBackground = (element) => {
	const layers = [];
	for (let node = element; node !== null; node = node.parentElement) {
		const color = toRgba(getComputedStyle(node).backgroundColor);
		if (color[3] > 0) layers.push(color);
		if (color[3] >= 1) break;
	}
	let [r, g, b] = [255, 255, 255];
	for (const [lr, lg, lb, la] of layers.reverse()) {
		r = lr * la + r * (1 - la);
		g = lg * la + g * (1 - la);
		b = lb * la + b * (1 - la);
	}
	return [r, g, b];
};
const luminance = ([r, g, b]) => {
	const f = (v) => {
		const s = v / 255;
		return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
const contrast = (element) => {
	const [a, b] = [
		luminance(toRgba(getComputedStyle(element).color)),
		luminance(effectiveBackground(element)),
	].sort((x, y) => y - x);
	return Number(((a + 0.05) / (b + 0.05)).toFixed(2));
};
const badgeContrast = () =>
	Object.fromEntries(
		["positive", "negative", "warning", "neutral"].map((tone) => {
			const el = document.querySelector(`.domain-status[data-tone="${tone}"]`);
			return [tone, el === null ? null : contrast(el)];
		}),
	);

const laneTiming = (fragment) =>
	performance
		.getEntriesByType("resource")
		.filter((entry) => entry.name.includes(fragment))
		.map((entry) => Math.round(entry.duration));
```

Widths: 320, 768, 1024 and 1440, at 900px tall. Report every number verbatim. Anything not exercised is reported as "not verified".

## File ownership by wave

| Wave | Task                       | Owns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | 1 `@senly/ui` table        | `packages/ui/src/components/table.tsx`, `packages/ui/src/components/table.css`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 1    | 2 lib helpers              | `ui/src/lib/domain-format.ts`, `ui/src/lib/domain-labels.ts` (new), `ui/src/lib/empty-filter-copy.ts` (new), `ui/src/lib/cursor-pager.ts`, `ui/src/lib/persisted-flag.ts` (new), `ui/tests/domain-format.test.ts`, `ui/tests/domain-labels.test.ts` (new), `ui/tests/empty-filter-copy.test.ts` (new), `ui/tests/cursor-pager.test.ts`, `ui/tests/persisted-flag.test.ts` (new)                                                                                                                                                                                                                                                             |
| 1    | 3 shared components        | `ui/src/components/domain-columns.ts`, `domain-list-table.tsx`, `domain-pager.tsx`, `time-cell.tsx`, `status-badge.tsx`, `customer-cell.tsx`, `delivery-columns.tsx` (all new); `ui/src/components/related-cards.tsx`; `ui/src/routes/domain.css`; `ui/src/routes/invoices/detail.tsx` (only `InvoiceStatusBadge`); `ui/src/routes/webhooks/queue.tsx` (import line only); `ui/tests/domain-columns.test.ts` (new), `ui/tests/delivery-columns.test.ts` (new), `ui/tests/invoice-status.test.ts` (new), `ui/tests/webhooks-page.test.ts` (import line only)                                                                                 |
| 1    | 4 lane + fixture           | `packages/studio/src/lanes/domain/contract.ts`, `read.ts`, `index.ts`; `apps/studio-fixture/src/seed.ts`; `packages/studio/tests/domain-*.test.ts` and `fixture-*.test.ts` (new `domain-payments-mapping.test.ts`; cases in `domain-reads-phase3`, `domain-reads-catalog`, `domain-reads-subscriptions`, `domain-invoices-mapping`; default-limit and stub fixes elsewhere); the UI tests that pin the literal default `25` (`ui/tests/checkout-sessions-search.test.ts`, `customers-search.test.ts`, `events-page.test.ts`, `invoices-page.test.ts`, `meters-search.test.ts`, `payment-intents-page.test.ts`), the default assertions only |
| 1    | 5 shell                    | `ui/src/shell/root-layout.tsx`, `ui/src/shell/not-found.tsx` (new), `ui/src/shell/forget-pairing-dialog.tsx` (new), `ui/src/router.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 1    | 6 database explorer        | `ui/src/routes/database/layout.tsx`, `ui/src/components/data-grid.tsx`, `data-grid.css`, `cell-value.tsx`, `cell-text.ts`, `data-grid-width.ts` (new), `ui/src/routes/database/console/results.tsx`, `console/results-view.ts`; `packages/studio/src/lanes/database/contract.ts`, `run.ts`; `packages/studio/tests/database-run.test.ts`, `ui/tests/console-results-view.test.ts`, `ui/tests/console-results.test.tsx`, `ui/tests/data-grid-width.test.ts` (new)                                                                                                                                                                            |
| 2    | 7 customers                | `ui/src/routes/customers/list.tsx`, `search.ts`, `detail.tsx`; `ui/tests/customers-search.test.ts`, `customer-detail-phase3.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 2    | 8 subscriptions            | `ui/src/routes/subscriptions/list.tsx`, `search.ts`, `detail.tsx`, `format.ts`; `ui/tests/subscriptions-search.test.ts`, `subscriptions-page.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 2    | 9 invoices                 | `ui/src/routes/invoices/list.tsx`, `search.ts`, `detail.tsx`; `ui/tests/invoices-page.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 2    | 10 products and prices     | `ui/src/routes/products/list.tsx`, `search.ts`, `detail.tsx`; `ui/src/routes/prices/list.tsx`, `search.ts`; `ui/tests/products-page.test.ts`, `prices-page.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 2    | 11 discounts               | `ui/src/routes/discounts/list.tsx`, `search.ts`, `detail.tsx`; `ui/tests/discounts-page.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 2    | 12 meters                  | `ui/src/routes/meters/list.tsx`, `search.ts`; `ui/tests/meters-search.test.ts`, `meters-page.test.ts` (new)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 2    | 13 payment intents         | `ui/src/routes/payment-intents/list.tsx`, `search.ts`, `detail.tsx`, `format.ts`; `ui/tests/payment-intents-page.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 2    | 14 transactions            | `ui/src/routes/transactions/list.tsx`, `search.ts`, `detail.tsx`; `ui/tests/transactions-page.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 2    | 15 checkout sessions       | `ui/src/routes/checkout-sessions/list.tsx`, `search.ts`, `detail.tsx`; `ui/tests/checkout-sessions-search.test.ts`, `checkout-sessions-page.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 2    | 16 events                  | `ui/src/routes/events/list.tsx`, `search.ts`, `detail.tsx`; `ui/src/routes/live-control.tsx`; `ui/tests/events-page.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 2    | 17 usage events            | `ui/src/routes/usage-events/list.tsx`, `search.ts`; `ui/tests/usage-events-search.test.ts`, `usage-events-page.test.ts` (new)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 2    | 18 webhooks and deliveries | `ui/src/routes/webhooks/list.tsx`, `search.ts`, `detail.tsx`, `deliveries.tsx` (new), `queue.tsx` (deleted); `ui/src/routes/webhook-deliveries/detail.tsx`; `ui/tests/webhooks-page.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 3    | 19 cleanup + acceptance    | `ui/src/routes/domain.css`; any file Main assigns from queued requests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

`ui/` above means `packages/studio/ui/`.

---

# Wave 1 (six tasks in parallel)

### Task 1: `@senly/ui` Table: compact density, sticky columns, row focus, hover gating

**Files:**

- Modify: `/home/selemondev/Work/senly-wt/tables/packages/ui/src/components/table.tsx:8-21` (the `Table` component), and the export block `:121-130`
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/ui/src/components/table.css:23-35` (row and hover rules), and append after `:66`
- Test: `/home/selemondev/Work/senly-wt/tables/packages/ui/tests/table.test.tsx`. Run it, but add no new case: a density test would only pin wiring.

**Interfaces:**

- Produces: `Table` props `density?: "default" | "compact"`, `stickyFirstColumn?: boolean`, `stickyLastColumn?: boolean`, and an exported `TableProps` type. They render as `data-density="compact"`, `data-sticky-first=""` and `data-sticky-last=""` on the `<table>`.

- [ ] **Step 1: Give `Table` the three props**

Replace `table.tsx:8-21` with:

```tsx
type TableProps = ComponentPropsWithoutRef<"table"> & {
	/** `compact`: 36px rows and a 32px header, for dense single-line lists. */
	density?: "default" | "compact";
	/** Pin the first column while the table scrolls sideways. */
	stickyFirstColumn?: boolean;
	/** Pin the last column (row actions) while the table scrolls sideways. */
	stickyLastColumn?: boolean;
};

const Table = forwardRef<HTMLTableElement, TableProps>(function Table(
	{
		className,
		density = "default",
		stickyFirstColumn = false,
		stickyLastColumn = false,
		...props
	},
	ref,
) {
	return (
		<div data-slot="table-container" className="senly-table__container">
			<table
				ref={ref}
				data-slot="table"
				data-density={density === "compact" ? "compact" : undefined}
				data-sticky-first={stickyFirstColumn ? "" : undefined}
				data-sticky-last={stickyLastColumn ? "" : undefined}
				className={cn("senly-table", className)}
				{...props}
			/>
		</div>
	);
});
```

Add `export type { TableProps };` above the existing `export { … }` block.

- [ ] **Step 2: Gate hover, highlight the focused row, and add density and sticky rules**

Replace `table.css:33-35` (the unconditional hover rule) with:

```css
@media (hover: hover) {
	:where(.senly-table__body .senly-table__row:hover) {
		background-color: var(--senly-color-muted, #f0f0f2);
	}
}

/* Keyboard focus on any control inside a row lights the whole row, so J/K
 * row stepping is visible beyond the 16px link that holds focus. */
:where(.senly-table__body .senly-table__row:has(:focus-visible)) {
	background-color: var(--senly-color-muted, #f0f0f2);
}
```

Append after the `.senly-table__cell` rule (`table.css:62-66`):

```css
:where(.senly-table[data-density="compact"]) :where(.senly-table__head) {
	height: 2rem;
}

:where(.senly-table[data-density="compact"]) :where(.senly-table__cell) {
	height: 2.25rem;
	padding-block: 0;
}

/* A pinned cell paints the surface under it, or the scrolled columns show
 * through; it repeats the row's hover and focus fill for the same reason. */
:where(.senly-table[data-sticky-first])
	:where(
		.senly-table__head:first-child,
		.senly-table__cell:first-child:not([colspan])
	) {
	position: sticky;
	left: 0;
	z-index: 1;
	background-color: var(--senly-color-card, #ffffff);
}

:where(.senly-table[data-sticky-last])
	:where(
		.senly-table__head:last-child,
		.senly-table__cell:last-child:not([colspan])
	) {
	position: sticky;
	right: 0;
	z-index: 1;
	background-color: var(--senly-color-card, #ffffff);
}

@media (hover: hover) {
	:where(
			.senly-table[data-sticky-first] .senly-table__body .senly-table__row:hover
		)
		> :where(.senly-table__cell:first-child),
	:where(
			.senly-table[data-sticky-last] .senly-table__body .senly-table__row:hover
		)
		> :where(.senly-table__cell:last-child) {
		background-color: var(--senly-color-muted, #f0f0f2);
	}
}

:where(
		.senly-table[data-sticky-first]
			.senly-table__body
			.senly-table__row:has(:focus-visible)
	)
	> :where(.senly-table__cell:first-child),
:where(
		.senly-table[data-sticky-last]
			.senly-table__body
			.senly-table__row:has(:focus-visible)
	)
	> :where(.senly-table__cell:last-child) {
	background-color: var(--senly-color-muted, #f0f0f2);
}
```

- [ ] **Step 3: Run the existing table test**

Run: `bunx vitest run packages/ui/tests/table.test.tsx`
Expected: PASS (1 test).

- [ ] **Step 4: Commit**

```bash
git add packages/ui/src/components/table.tsx packages/ui/src/components/table.css
git commit -m "feat(ui): add compact density and sticky columns to Table" -m "Studio's lists need 36px rows and a pinned identity column without overriding the component from route CSS. Row hover now waits for a hover-capable pointer, and a focused row highlights as a whole so keyboard stepping is visible."
```

---

### Task 2: Pure list helpers (time, labels, empty copy, page size, persisted flag)

**Files:**

- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/lib/domain-format.ts:43-96`
- Create: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/lib/domain-labels.ts`
- Create: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/lib/empty-filter-copy.ts`
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/lib/cursor-pager.ts:1-35`
- Create: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/lib/persisted-flag.ts`
- Test: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/tests/domain-format.test.ts`, `domain-labels.test.ts` (new), `empty-filter-copy.test.ts` (new), `cursor-pager.test.ts`, `persisted-flag.test.ts` (new)

**Interfaces:**

- Produces, `lib/domain-format.ts`:

  ```ts
  formatListTime(iso: string | null, now?: Date): string
  formatListDate(iso: string | null, now?: Date): string
  listTimeTitle(iso: string): string
  formatRelativeTime(iso: string, now?: Date): string
  formatDuration(ms: number | null): string
  isPastDue(dueDate: string | null, now: Date): boolean
  type StatusTone = "positive" | "negative" | "warning" | "neutral"
  statusTone(status: string): StatusTone  // unchanged signature
  ```

- Produces, `lib/domain-labels.ts`:

  ```ts
  sentenceCase(value: string): string
  TRANSACTION_STATUS_LABELS: Record<TransactionStatus, string>
  TRANSACTION_TYPE_LABELS: Record<TransactionType, string>
  PROVIDER_LABELS: Record<string, string>
  providerLabel(provider: string): string
  DELIVERY_STATUS_LABELS: Record<DeliveryStatus, string>
  deliveryStatusLabel(status: string): string
  DELIVERY_TRIGGER_LABELS: Record<DeliveryTrigger, string>
  STATUS_FILTER_LABEL = "Filter by status"
  ALL_STATUSES_LABEL = "All statuses"
  ```

- Produces, `lib/empty-filter-copy.ts`:

  ```ts
  type ListFilter = { kind: "term" | "value"; label: string; value: string }
  type EmptyFilterCopy = { title: string; body: string; action: "Clear filters" }
  emptyFilterCopy(plural: string, filters: readonly ListFilter[]): EmptyFilterCopy | null
  ```

- Produces, `lib/cursor-pager.ts`:

  ```ts
  PAGE_SIZES = [25, 50, 100] as const
  type PageSize = 25 | 50 | 100
  isPageSize(value: number): value is PageSize
  pageSizeField  // a zod schema whose output is number
  ```

- Produces, `lib/persisted-flag.ts`:

  ```ts
  RAIL_OPEN_KEY = "senly-studio.rail-open"
  TABLE_LIST_COLLAPSED_KEY = "senly-studio.db-table-list-collapsed"
  readPersistedFlag(storage: Pick<Storage, "getItem">, key: string, fallback: boolean): boolean
  usePersistedFlag(key: string, fallback: boolean): [boolean, Dispatch<SetStateAction<boolean>>]
  ```

- [ ] **Step 1: Write the failing tests**

Append to `ui/tests/domain-format.test.ts`. Its import line becomes:

```ts
import {
	formatDuration,
	formatListDate,
	formatListTime,
	formatRelativeTime,
	isPastDue,
	listTimeTitle,
	shortId,
	statusTone,
} from "../src/lib/domain-format";
```

```ts
/** Local wall-clock instant, so the cases hold in every machine timezone. */
const local = (
	y: number,
	m: number,
	d: number,
	h = 0,
	min = 0,
	s = 0,
): string => new Date(y, m, d, h, min, s).toISOString();
/** ICU puts a narrow no-break space before AM/PM; compare as plain text. */
const plain = (text: string): string => text.replace(/\u202f/g, " ");
const NOW = new Date(2026, 9, 1, 12, 0, 0);

describe("formatListTime", () => {
	it("shows month, day and time in the current year", () => {
		expect(plain(formatListTime(local(2026, 0, 4, 17, 2), NOW))).toBe(
			"Jan 4, 5:02 PM",
		);
	});
	it("shows the date with its year in any other year", () => {
		expect(formatListTime(local(2025, 0, 4, 17, 2), NOW)).toBe("Jan 4, 2025");
	});
	it("dashes a missing value and keeps an unparseable one", () => {
		expect(formatListTime(null, NOW)).toBe("—");
		expect(formatListTime("not a date", NOW)).toBe("not a date");
	});
});

describe("formatListDate", () => {
	it("drops the year in the current year only", () => {
		expect(formatListDate(local(2026, 0, 24), NOW)).toBe("Jan 24");
		expect(formatListDate(local(2025, 0, 24), NOW)).toBe("Jan 24, 2025");
	});
});

describe("listTimeTitle", () => {
	it("names the local time with its zone, then the ISO instant", () => {
		const iso = local(2026, 0, 4, 17, 2, 30);
		const title = plain(listTimeTitle(iso));
		expect(title.startsWith("Jan 4, 2026, 5:02:30 PM ")).toBe(true);
		expect(title.endsWith(` · ${iso}`)).toBe(true);
	});
});

describe("formatRelativeTime", () => {
	it("uses the largest whole unit, in both directions", () => {
		// July: no IANA zone changes its clock in these days, so 3 days stays 72 hours.
		const now = new Date(2026, 6, 1, 12, 0, 0);
		expect(formatRelativeTime(local(2026, 6, 4, 12), now)).toBe("in 3 days");
		expect(formatRelativeTime(local(2026, 6, 1, 10), now)).toBe("2 hours ago");
		expect(formatRelativeTime(local(2026, 6, 2, 12), now)).toBe("tomorrow");
	});
});

describe("formatDuration", () => {
	it("shows milliseconds below a second and tenths of a second above", () => {
		expect(formatDuration(139)).toBe("139 ms");
		expect(formatDuration(30_000)).toBe("30.0 s");
		expect(formatDuration(1_250)).toBe("1.3 s");
		expect(formatDuration(null)).toBe("—");
	});
});

describe("isPastDue", () => {
	it("is true only for a due date before now", () => {
		expect(isPastDue(local(2026, 8, 30), NOW)).toBe(true);
		expect(isPastDue(local(2026, 9, 2), NOW)).toBe(false);
		expect(isPastDue(null, NOW)).toBe(false);
	});
});

describe("statusTone, attention and terminal states", () => {
	it("warns on states that need the reader and quiets deliberate ends", () => {
		for (const status of [
			"REQUIRES_ACTION",
			"PAST_DUE",
			"INCOMPLETE",
			"RETRYING",
		]) {
			expect(statusTone(status)).toBe("warning");
		}
		expect(statusTone("CANCELED")).toBe("neutral");
		expect(statusTone("UNCOLLECTIBLE")).toBe("negative");
		expect(statusTone("failed")).toBe("negative");
	});
});
```

Create `ui/tests/domain-labels.test.ts`:

```ts
import { describe, expect, it } from "vitest";

import {
	deliveryStatusLabel,
	providerLabel,
	sentenceCase,
} from "../src/lib/domain-labels";

describe("sentenceCase", () => {
	it("turns an enum constant into a sentence-case label", () => {
		expect(sentenceCase("PAST_DUE")).toBe("Past due");
		expect(sentenceCase("requires_payment_method")).toBe(
			"Requires payment method",
		);
	});
});

describe("providerLabel", () => {
	it("names M-Pesa and falls back to sentence case for an unknown provider", () => {
		expect(providerLabel("DARAJA")).toBe("M-Pesa (Daraja)");
		expect(providerLabel("daraja")).toBe("M-Pesa (Daraja)");
		expect(providerLabel("CARD_GATEWAY")).toBe("Card gateway");
	});
});

describe("deliveryStatusLabel", () => {
	it("words PROCESSING as Sending and keeps an unknown status readable", () => {
		expect(deliveryStatusLabel("PROCESSING")).toBe("Sending");
		expect(deliveryStatusLabel("RETRYING")).toBe("Retrying");
		expect(deliveryStatusLabel("DEAD_LETTER")).toBe("Dead letter");
	});
});
```

Create `ui/tests/empty-filter-copy.test.ts`:

```ts
import { describe, expect, it } from "vitest";

import { emptyFilterCopy } from "../src/lib/empty-filter-copy";

describe("emptyFilterCopy", () => {
	it("has no filtered copy when nothing filters the list", () => {
		expect(emptyFilterCopy("customers", [])).toBeNull();
	});

	it("quotes the reader's own term in the title and the body", () => {
		expect(
			emptyFilterCopy("customers", [
				{ kind: "term", label: "search", value: "zzzqqq" },
			]),
		).toEqual({
			title: "No customers match “zzzqqq”",
			body: "Filtered by search “zzzqqq”.",
			action: "Clear filters",
		});
	});

	it("names every filter by its display value", () => {
		expect(
			emptyFilterCopy("payment intents", [
				{ kind: "value", label: "status", value: "Failed" },
				{ kind: "value", label: "customer", value: "Ruth Achieng" },
			]),
		).toEqual({
			title: "No payment intents match these filters",
			body: "Filtered by status Failed and customer Ruth Achieng.",
			action: "Clear filters",
		});
	});

	it("lists three filters with a serial comma and leads with the term", () => {
		const copy = emptyFilterCopy("invoices", [
			{ kind: "value", label: "status", value: "Void" },
			{ kind: "term", label: "number", value: "INV-9999" },
			{ kind: "value", label: "customer", value: "James Daniels" },
		]);
		expect(copy?.title).toBe("No invoices match “INV-9999”");
		expect(copy?.body).toBe(
			"Filtered by status Void, number “INV-9999”, and customer James Daniels.",
		);
	});
});
```

Append to `ui/tests/cursor-pager.test.ts`, adding `isPageSize` and `pageSizeField` to its import from `../src/lib/cursor-pager`:

```ts
describe("pageSizeField", () => {
	it("keeps an offered size and heals anything else to 50", () => {
		expect(pageSizeField.parse("100")).toBe(100);
		expect(pageSizeField.parse(25)).toBe(25);
		expect(pageSizeField.parse("10")).toBe(50);
		expect(pageSizeField.parse("abc")).toBe(50);
		expect(pageSizeField.parse(undefined)).toBe(50);
	});
	it("treats only the offered sizes as page sizes", () => {
		expect(isPageSize(50)).toBe(true);
		expect(isPageSize(200)).toBe(false);
	});
});
```

Create `ui/tests/persisted-flag.test.ts`:

```ts
import { describe, expect, it } from "vitest";

import { readPersistedFlag } from "../src/lib/persisted-flag";

const storage = (value: string | null) => ({ getItem: () => value });

describe("readPersistedFlag", () => {
	it("reads the two stored spellings and falls back on anything else", () => {
		expect(readPersistedFlag(storage("true"), "k", false)).toBe(true);
		expect(readPersistedFlag(storage("false"), "k", true)).toBe(false);
		expect(readPersistedFlag(storage(null), "k", true)).toBe(true);
		expect(readPersistedFlag(storage("yes"), "k", false)).toBe(false);
	});
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `bunx vitest run packages/studio/ui/tests/domain-format.test.ts packages/studio/ui/tests/domain-labels.test.ts packages/studio/ui/tests/empty-filter-copy.test.ts packages/studio/ui/tests/cursor-pager.test.ts packages/studio/ui/tests/persisted-flag.test.ts`
Expected: FAIL with missing exports (`formatListTime`, `sentenceCase`, `emptyFilterCopy`, `pageSizeField`, `readPersistedFlag`).

- [ ] **Step 3: Implement `domain-format.ts`**

Add after `DATE` (`domain-format.ts:48-52`):

```ts
const LIST_TIME = new Intl.DateTimeFormat("en-US", {
	month: "short",
	day: "numeric",
	hour: "numeric",
	minute: "2-digit",
});

const LIST_DAY = new Intl.DateTimeFormat("en-US", {
	month: "short",
	day: "numeric",
});

const FULL = new Intl.DateTimeFormat("en-US", {
	dateStyle: "medium",
	timeStyle: "long",
});

const RELATIVE = new Intl.RelativeTimeFormat("en-US", { numeric: "auto" });

/** Largest unit first; a month is 30 days and a year 365, as a reader rounds. */
const RELATIVE_UNITS: ReadonlyArray<[Intl.RelativeTimeFormatUnit, number]> = [
	["year", 31_536_000_000],
	["month", 2_592_000_000],
	["day", 86_400_000],
	["hour", 3_600_000],
	["minute", 60_000],
	["second", 1_000],
];

const MILLISECONDS = new Intl.NumberFormat("en-US", {
	maximumFractionDigits: 0,
});
const SECONDS = new Intl.NumberFormat("en-US", {
	minimumFractionDigits: 1,
	maximumFractionDigits: 1,
});

const parseInstant = (iso: string): Date | null => {
	const at = new Date(iso);
	return Number.isNaN(at.getTime()) ? null : at;
};

/**
 * A list cell's time: `Jan 4, 5:02 PM` within the current year, where rows of
 * one day still order by eye, and `Jan 4, 2025` for anything older.
 */
export const formatListTime = (
	iso: string | null,
	now: Date = new Date(),
): string => {
	if (iso === null) return "—";
	const at = parseInstant(iso);
	if (at === null) return iso;
	return at.getFullYear() === now.getFullYear()
		? LIST_TIME.format(at)
		: DATE.format(at);
};

/** A date-only cell (Due, Renews, Expires): `Jan 24`, or `Jan 24, 2025`. */
export const formatListDate = (
	iso: string | null,
	now: Date = new Date(),
): string => {
	if (iso === null) return "—";
	const at = parseInstant(iso);
	if (at === null) return iso;
	return at.getFullYear() === now.getFullYear()
		? LIST_DAY.format(at)
		: DATE.format(at);
};

/** The hover text behind every list time: local with its zone, then the instant. */
export const listTimeTitle = (iso: string): string => {
	const at = parseInstant(iso);
	return at === null ? iso : `${FULL.format(at)} · ${at.toISOString()}`;
};

/** `in 3 days`, `2 hours ago`, `tomorrow`: the largest whole unit. */
export const formatRelativeTime = (
	iso: string,
	now: Date = new Date(),
): string => {
	const at = parseInstant(iso);
	if (at === null) return iso;
	const delta = at.getTime() - now.getTime();
	for (const [unit, size] of RELATIVE_UNITS) {
		if (Math.abs(delta) >= size)
			return RELATIVE.format(Math.trunc(delta / size), unit);
	}
	return RELATIVE.format(0, "second");
};

/** A response time: `139 ms`, or `30.0 s` from one second up. */
export const formatDuration = (ms: number | null): string => {
	if (ms === null) return "—";
	return ms < 1_000
		? `${MILLISECONDS.format(ms)} ms`
		: `${SECONDS.format(ms / 1_000)} s`;
};

/** Whether a due date has already passed at `now`. */
export const isPastDue = (dueDate: string | null, now: Date): boolean => {
	if (dueDate === null) return false;
	const at = parseInstant(dueDate);
	return at !== null && at.getTime() < now.getTime();
};
```

Replace `domain-format.ts:72-93` (the tone doc comment, `StatusTone` and `STATUS_TONES`) with:

```ts
/**
 * Status vocabulary mapped onto a tone rather than a `@senly/ui` variant: the
 * library's status variants are fills, and a filled badge in every row is
 * louder than a status column should be. Tones are coloured in `domain.css`.
 * Warning marks a state the reader has to act on; a deliberate end
 * (Canceled, Void) stays neutral so red keeps meaning failure.
 */
export type StatusTone = "positive" | "negative" | "warning" | "neutral";

const STATUS_TONES: Record<string, StatusTone> = {
	SUCCEEDED: "positive",
	COMPLETED: "positive",
	COMPLETE: "positive",
	ACTIVE: "positive",
	PAID: "positive",
	TRIALING: "positive",
	FAILED: "negative",
	UNPAID: "negative",
	UNCOLLECTIBLE: "negative",
	REQUIRES_ACTION: "warning",
	PAST_DUE: "warning",
	INCOMPLETE: "warning",
	RETRYING: "warning",
};
```

Leave `statusTone`, `orDash`, `shortId`, `formatDate` and `formatDateTime` as they are.

- [ ] **Step 4: Create `domain-labels.ts`**

```ts
import { deliveryStatusSchema } from "../../../src/lanes/domain/contract";
import type {
	DeliveryStatus,
	DeliveryTrigger,
	TransactionStatus,
	TransactionType,
} from "../../../src/lanes/domain/contract";

/** `PAST_DUE` → `Past due`: an enum label a status map does not know yet. */
export const sentenceCase = (value: string): string => {
	const words = value.trim().toLowerCase().replace(/_+/g, " ");
	return words === ""
		? value
		: `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
};

export const TRANSACTION_STATUS_LABELS: Record<TransactionStatus, string> = {
	PENDING: "Pending",
	COMPLETED: "Completed",
	FAILED: "Failed",
	REVERSED: "Reversed",
};

export const TRANSACTION_TYPE_LABELS: Record<TransactionType, string> = {
	PAYMENT: "Payment",
	REFUND: "Refund",
};

export const PROVIDER_LABELS: Record<string, string> = {
	DARAJA: "M-Pesa (Daraja)",
};

export const providerLabel = (provider: string): string =>
	PROVIDER_LABELS[provider.toUpperCase()] ?? sentenceCase(provider);

/** PROCESSING is the worker sending it, which is what the reader sees happen. */
export const DELIVERY_STATUS_LABELS: Record<DeliveryStatus, string> = {
	PENDING: "Pending",
	PROCESSING: "Sending",
	SUCCEEDED: "Succeeded",
	FAILED: "Failed",
	RETRYING: "Retrying",
};

/** For wire shapes that carry the status as a plain string (an event row). */
export const deliveryStatusLabel = (status: string): string => {
	const known = deliveryStatusSchema.safeParse(status);
	return known.success
		? DELIVERY_STATUS_LABELS[known.data]
		: sentenceCase(status);
};

export const DELIVERY_TRIGGER_LABELS: Record<DeliveryTrigger, string> = {
	SYSTEM: "Automatic",
	MANUAL: "Manual",
	RETRY: "Retry",
};

/** Every list's status filter, worded once. */
export const STATUS_FILTER_LABEL = "Filter by status";
export const ALL_STATUSES_LABEL = "All statuses";
```

- [ ] **Step 5: Create `empty-filter-copy.ts`**

```ts
/**
 * One filter a list applies, as the reader would say it. `value` is already
 * the display label or customer name, never a raw enum or id; a `term` is
 * text the reader typed and is quoted back to them.
 */
export type ListFilter = {
	kind: "term" | "value";
	label: string;
	value: string;
};

export type EmptyFilterCopy = {
	title: string;
	body: string;
	action: "Clear filters";
};

const LIST = new Intl.ListFormat("en-US", {
	style: "long",
	type: "conjunction",
});

const quoted = (value: string): string => `“${value}”`;

/** The filtered-empty state every list shows; null when nothing filters it. */
export const emptyFilterCopy = (
	plural: string,
	filters: readonly ListFilter[],
): EmptyFilterCopy | null => {
	if (filters.length === 0) return null;
	const term = filters.find((filter) => filter.kind === "term");
	const parts = filters.map((filter) =>
		filter.kind === "term"
			? `${filter.label} ${quoted(filter.value)}`
			: `${filter.label} ${filter.value}`,
	);
	return {
		title:
			term === undefined
				? `No ${plural} match these filters`
				: `No ${plural} match ${quoted(term.value)}`,
		body: `Filtered by ${LIST.format(parts)}.`,
		action: "Clear filters",
	};
};
```

- [ ] **Step 6: Extend `cursor-pager.ts`**

After `import * as z from "zod";` add:

```ts
import { DOMAIN_LIST_LIMIT_DEFAULT } from "../../../src/lanes/domain/contract";
```

After the `cursorSearchFields` block (`cursor-pager.ts:21-28`) add:

```ts
/** The page sizes every domain list offers. */
export const PAGE_SIZES = [25, 50, 100] as const;
export type PageSize = (typeof PAGE_SIZES)[number];

export const isPageSize = (value: number): value is PageSize =>
	(PAGE_SIZES as readonly number[]).includes(value);

/**
 * A list's `limit` in its URL: an offered size, or the default. A hand-edited
 * `?limit=10` heals the same way on every list instead of rendering a size
 * the menu cannot show.
 */
export const pageSizeField = z.coerce
	.number()
	.refine(isPageSize)
	.catch(DOMAIN_LIST_LIMIT_DEFAULT);
```

- [ ] **Step 7: Create `persisted-flag.ts`**

```ts
import { useEffect, useState } from "react";
import type { Dispatch, SetStateAction } from "react";

/** Shell layout choices that survive a reload, keyed like `senly-studio.theme`. */
export const RAIL_OPEN_KEY = "senly-studio.rail-open";
export const TABLE_LIST_COLLAPSED_KEY = "senly-studio.db-table-list-collapsed";

/** A stored "true"/"false", or `fallback` for anything else. */
export const readPersistedFlag = (
	storage: Pick<Storage, "getItem">,
	key: string,
	fallback: boolean,
): boolean => {
	const stored = storage.getItem(key);
	if (stored === "true") return true;
	if (stored === "false") return false;
	return fallback;
};

/** `useState` for a boolean the next visit should start from. */
export const usePersistedFlag = (
	key: string,
	fallback: boolean,
): [boolean, Dispatch<SetStateAction<boolean>>] => {
	const [value, setValue] = useState(() =>
		readPersistedFlag(window.localStorage, key, fallback),
	);
	useEffect(() => {
		window.localStorage.setItem(key, String(value));
	}, [key, value]);
	return [value, setValue];
};
```

- [ ] **Step 8: Run the tests to see them pass**

Run the Step 2 command. Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add packages/studio/ui/src/lib packages/studio/ui/tests/domain-format.test.ts packages/studio/ui/tests/domain-labels.test.ts packages/studio/ui/tests/empty-filter-copy.test.ts packages/studio/ui/tests/cursor-pager.test.ts packages/studio/ui/tests/persisted-flag.test.ts
git commit -m "feat(studio): add list time, label and page-size helpers" -m "Lists showed date-only cells with a UTC tooltip that could name another day, raw enums, four styles of filtered-empty copy and two ways of healing a bad page size. One helper each makes every list read and heal the same way. Canceled moves to neutral and attention states get a warning tone."
```

---

### Task 3: Shared list components and the `domain.css` foundation

**Files:**

- Create: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/components/domain-columns.ts`, `domain-list-table.tsx`, `domain-pager.tsx`, `time-cell.tsx`, `status-badge.tsx`, `customer-cell.tsx`, `delivery-columns.tsx`
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/components/related-cards.tsx` (both tables)
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/domain.css:54-67,202-251` and append a block
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/invoices/detail.tsx:73-96` (only `INVOICE_STATUSES` and `InvoiceStatusBadge`)
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/webhooks/queue.tsx:57-62` (move `responseCodeTone` out) and its imports
- Test: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/tests/domain-columns.test.ts` (new), `delivery-columns.test.ts` (new), `invoice-status.test.ts` (new), `webhooks-page.test.ts:4` (import path)

**Interfaces:**

- Consumes (Task 1): `Table` props `density`, `stickyFirstColumn`, `stickyLastColumn`.
- Consumes (Task 2): `formatListTime`, `formatListDate`, `listTimeTitle`, `formatDuration`, `isPastDue`, `StatusTone`, `statusTone`, `deliveryStatusLabel`, `CursorPager`, `CursorSearch`, `PageSize`, `PAGE_SIZES`, `isPageSize`, `showingLabel`.
- Produces:

  ```ts
  // components/domain-columns.ts
  type ColumnKind = "id" | "text" | "money" | "count" | "status" | "date" | "datetime"
  type ColumnPriority = 1 | 2 | 3
  type DomainColumn<T> = {
    id: string;
    header: string;
    kind: ColumnKind;
    priority: ColumnPriority;
    cell: (row: T) => ReactNode;
    title?: (row: T) => string | undefined;
    className?: string;
  }
  SKELETON_ROWS_MAX = 18
  skeletonRowCount(limit: number): number
  columnAlign(kind: ColumnKind): "start" | "end"
  cellClassName(column: { kind: ColumnKind; className?: string | undefined }): string | undefined

  // components/domain-list-table.tsx
  DomainListTable<T extends { id: string }>(props: {
    label: string;
    columns: ReadonlyArray<DomainColumn<T>>;
    rows: ReadonlyArray<T>;
    pending: boolean;
    fetching: boolean;
    limit: number;
    rowsRef?: RefObject<HTMLDivElement | null>;
    empty: ReactNode;
  }): ReactElement
  DomainEmpty(props: { title: string; body: string; action?: ReactNode }): ReactElement

  // components/domain-pager.tsx
  DomainPager(props: {
    pager: CursorPager;
    limit: number;
    noun: string;
    total?: number | undefined;
    pending: boolean;
    onPage: (patch: CursorSearch) => void;
    onLimit: (limit: PageSize) => void;
  }): ReactElement | null

  // components/time-cell.tsx
  TimeCell(props: { iso: string | null; format?: "datetime" | "date"; prefix?: string }): ReactElement

  // components/status-badge.tsx
  StatusBadge(props: { tone: StatusTone; title?: string | undefined; children: ReactNode }): ReactElement
  StatusCell(props: { children: ReactNode; note?: ReactNode }): ReactElement

  // components/customer-cell.tsx
  CustomerCell(props: { id: string | null; name: string | null; email?: string | null | undefined; lead?: boolean }): ReactElement
  useCustomerLabel(id: string | undefined): string | null  // a filter's display name: the customer's name, its short id while loading, null when unset

  // components/delivery-columns.tsx
  type DeliveryScope = "all" | "endpoint" | "event"
  responseCodeTone(code: number | null): StatusTone
  DeliveryStatusBadge(props: { status: string }): ReactElement
  type DeliveryWhen = { kind: "retry" | "delivered"; at: string }
  deliveryWhen(delivery: Pick<DeliverySummary, "status" | "nextRetryAt" | "deliveredAt">): DeliveryWhen | null
  deliveryColumns(scope: DeliveryScope): DomainColumn<DeliverySummary>[]

  // routes/invoices/detail.tsx
  invoiceBadge(status: InvoiceStatus, dueDate: string | null, now: Date): { label: string; tone: StatusTone }
  InvoiceStatusBadge(props: { status: InvoiceStatus; dueDate?: string | null }): ReactElement
  ```

- CSS classes produced in `domain.css`:
  - `.domain-list__heading`, `.domain-list__primary`;
  - `.domain-cell--mono`, `.domain-cell--time`, `.domain-cell__clip--short`;
  - `.domain-status-cell`, `.domain-row-link--lead`, `.domain-live-banner`;
  - `.domain-line[data-kind=…]`;
  - `.domain-status[data-tone="warning"|"neutral"]`.
- Note: `delivery-columns.tsx` imports `hostOf` from `routes/webhooks/search.ts`; Task 18 keeps that export.

- [ ] **Step 1: Write the failing tests**

`ui/tests/domain-columns.test.ts`:

```ts
import { describe, expect, it } from "vitest";

import {
	cellClassName,
	columnAlign,
	skeletonRowCount,
} from "../src/components/domain-columns";

describe("columnAlign", () => {
	it("puts money and counts on the trailing edge, everything else leading", () => {
		expect(columnAlign("money")).toBe("end");
		expect(columnAlign("count")).toBe("end");
		for (const kind of ["id", "text", "status", "date", "datetime"] as const) {
			expect(columnAlign(kind)).toBe("start");
		}
	});
});

describe("cellClassName", () => {
	it("derives the kind's class and keeps the column's own", () => {
		expect(cellClassName({ kind: "money" })).toBe("domain-cell--amount");
		expect(cellClassName({ kind: "id", className: "domain-cell--muted" })).toBe(
			"domain-cell--mono domain-cell--muted",
		);
		expect(cellClassName({ kind: "datetime" })).toBe("domain-cell--time");
		expect(cellClassName({ kind: "text" })).toBeUndefined();
	});
});

describe("skeletonRowCount", () => {
	it("fills a screen but never exceeds the page", () => {
		expect(skeletonRowCount(50)).toBe(18);
		expect(skeletonRowCount(5)).toBe(5);
		expect(skeletonRowCount(0)).toBe(1);
	});
});
```

`ui/tests/delivery-columns.test.ts`:

```ts
import { describe, expect, it } from "vitest";

import {
	deliveryColumns,
	deliveryWhen,
	responseCodeTone,
} from "../src/components/delivery-columns";

describe("deliveryWhen", () => {
	it("shows the retry time while retrying and the success time once delivered", () => {
		expect(
			deliveryWhen({
				status: "RETRYING",
				nextRetryAt: "2026-01-05T09:03:00.000Z",
				deliveredAt: null,
			}),
		).toEqual({ kind: "retry", at: "2026-01-05T09:03:00.000Z" });
		expect(
			deliveryWhen({
				status: "SUCCEEDED",
				nextRetryAt: null,
				deliveredAt: "2026-01-05T09:00:00.000Z",
			}),
		).toEqual({ kind: "delivered", at: "2026-01-05T09:00:00.000Z" });
		expect(
			deliveryWhen({ status: "FAILED", nextRetryAt: null, deliveredAt: null }),
		).toBeNull();
	});
});

describe("deliveryColumns", () => {
	it("drops the column that equals the page's scope and keeps a P1 primary link", () => {
		expect(deliveryColumns("all").map((c) => c.id)).toEqual([
			"event",
			"endpoint",
			"status",
			"code",
			"attempts",
			"duration",
			"when",
			"created",
		]);
		expect(deliveryColumns("endpoint").map((c) => c.id)).not.toContain(
			"endpoint",
		);
		const event = deliveryColumns("event");
		expect(event.map((c) => c.id)).not.toContain("event");
		expect(event[0]?.id).toBe("endpoint");
		expect(event[0]?.priority).toBe(1);
	});
});

describe("responseCodeTone", () => {
	it("tones a 2xx positive, a 4xx/5xx negative and anything else neutral", () => {
		expect(responseCodeTone(204)).toBe("positive");
		expect(responseCodeTone(502)).toBe("negative");
		expect(responseCodeTone(301)).toBe("neutral");
		expect(responseCodeTone(null)).toBe("neutral");
	});
});
```

`ui/tests/invoice-status.test.ts`:

```ts
import { describe, expect, it } from "vitest";

import { invoiceBadge } from "../src/routes/invoices/detail";

const NOW = new Date("2026-10-01T12:00:00.000Z");

describe("invoiceBadge", () => {
	it("calls an open invoice past its due date Past due, in the warning tone", () => {
		expect(invoiceBadge("OPEN", "2026-09-30T00:00:00.000Z", NOW)).toEqual({
			label: "Past due",
			tone: "warning",
		});
	});
	it("keeps an open invoice that is not yet due, and every other status, as stored", () => {
		expect(invoiceBadge("OPEN", "2026-10-30T00:00:00.000Z", NOW)).toEqual({
			label: "Open",
			tone: "neutral",
		});
		expect(invoiceBadge("OPEN", null, NOW)).toEqual({
			label: "Open",
			tone: "neutral",
		});
		expect(invoiceBadge("PAID", "2026-09-30T00:00:00.000Z", NOW)).toEqual({
			label: "Paid",
			tone: "positive",
		});
	});
});
```

In `ui/tests/webhooks-page.test.ts:4`, change the import to two lines:

```ts
import { responseCodeTone } from "../src/components/delivery-columns";
import { cutToWindow } from "../src/routes/webhooks/queue";
```

Delete that file's `responseCodeTone` describe block; `delivery-columns.test.ts` now owns it.

- [ ] **Step 2: Run them to see them fail**

Run: `bunx vitest run packages/studio/ui/tests/domain-columns.test.ts packages/studio/ui/tests/delivery-columns.test.ts packages/studio/ui/tests/invoice-status.test.ts`
Expected: FAIL (modules or exports missing).

- [ ] **Step 3: Create `domain-columns.ts`**

```ts
import type { ReactNode } from "react";

/** What a column holds; alignment, mono and the skeleton bar follow from it. */
export type ColumnKind =
	"id" | "text" | "money" | "count" | "status" | "date" | "datetime";

/** 1 always shows; 3 hides below a 56rem table, 2 below 40rem. */
export type ColumnPriority = 1 | 2 | 3;

export type DomainColumn<T> = {
	id: string;
	header: string;
	kind: ColumnKind;
	priority: ColumnPriority;
	cell: (row: T) => ReactNode;
	title?: (row: T) => string | undefined;
	/** Role classes for this column's cells, e.g. `domain-cell--muted`. */
	className?: string;
};

/** A compact screenful at 1440×900: (719 − 32) / 36. */
export const SKELETON_ROWS_MAX = 18;

export const skeletonRowCount = (limit: number): number =>
	Math.max(1, Math.min(limit, SKELETON_ROWS_MAX));

export const columnAlign = (kind: ColumnKind): "start" | "end" =>
	kind === "money" || kind === "count" ? "end" : "start";

const KIND_CLASS: Record<ColumnKind, string | undefined> = {
	id: "domain-cell--mono",
	text: undefined,
	money: "domain-cell--amount",
	count: "domain-cell--amount",
	status: undefined,
	date: "domain-cell--time",
	datetime: "domain-cell--time",
};

/** The `th`/`td` class for a column: its kind's role, then its own. */
export const cellClassName = (column: {
	kind: ColumnKind;
	className?: string | undefined;
}): string | undefined => {
	const classes = [KIND_CLASS[column.kind], column.className].filter(
		(value): value is string => value !== undefined && value !== "",
	);
	return classes.length === 0 ? undefined : classes.join(" ");
};
```

- [ ] **Step 4: Create `domain-list-table.tsx`**

```tsx
import { Skeleton } from "@senly/ui/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/table";
import type { MouseEvent, ReactElement, ReactNode, RefObject } from "react";

import "../routes/domain.css";
import type { DomainColumn } from "./domain-columns";
import { cellClassName, skeletonRowCount } from "./domain-columns";

/** The row's real link to its record; J/K step through the same elements. */
const ROW_LINK = ".domain-rows__link";

/**
 * A click anywhere in a row follows its primary link, unless it landed on a
 * control of its own. Clicking the real `<Link>` keeps its state, and the
 * link itself already handles Cmd/Ctrl- and middle-click.
 */
const followRowLink = (event: MouseEvent<HTMLTableRowElement>): void => {
	if (
		event.target instanceof Element &&
		event.target.closest(
			"a, button, input, select, textarea, [role='button']",
		) !== null
	) {
		return;
	}
	event.currentTarget.querySelector<HTMLAnchorElement>(ROW_LINK)?.click();
};

export const DomainEmpty = ({
	title,
	body,
	action,
}: {
	title: string;
	body: string;
	action?: ReactNode;
}): ReactElement => (
	<div className="domain-empty">
		<p className="domain-empty__title">{title}</p>
		<p className="domain-empty__body">{body}</p>
		{action ?? null}
	</div>
);

export type DomainListTableProps<T extends { id: string }> = {
	/** The table's accessible name, e.g. "Customers". */
	label: string;
	columns: ReadonlyArray<DomainColumn<T>>;
	rows: ReadonlyArray<T>;
	/** The first page is still in flight: draw the skeleton. */
	pending: boolean;
	/** Any read is in flight: dim the rows on screen. */
	fetching: boolean;
	limit: number;
	/** The `.domain-rows` element `useListHotkeys` steps through. */
	rowsRef?: RefObject<HTMLDivElement | null>;
	/** Shown in one full-width row when there are no rows. */
	empty: ReactNode;
};

export const DomainListTable = <T extends { id: string }>({
	label,
	columns,
	rows,
	pending,
	fetching,
	limit,
	rowsRef,
	empty,
}: DomainListTableProps<T>): ReactElement => (
	<div
		ref={rowsRef}
		className="domain-rows"
		data-busy={fetching}
		aria-busy={fetching}
	>
		<Table
			className="domain-rows__table"
			density="compact"
			stickyFirstColumn
			aria-label={label}
		>
			<TableHeader>
				<TableRow>
					{columns.map((column) => (
						<TableHead
							key={column.id}
							className={cellClassName(column)}
							data-priority={column.priority}
						>
							{column.header}
						</TableHead>
					))}
				</TableRow>
			</TableHeader>
			<TableBody>
				{pending ? (
					Array.from({ length: skeletonRowCount(limit) }, (_, index) => (
						<TableRow
							key={index}
							className="domain-rows__row"
							aria-hidden="true"
						>
							{columns.map((column) => (
								<TableCell
									key={column.id}
									className={cellClassName(column)}
									data-priority={column.priority}
								>
									<Skeleton className="domain-line" data-kind={column.kind} />
								</TableCell>
							))}
						</TableRow>
					))
				) : rows.length === 0 ? (
					<TableRow className="domain-rows__row domain-rows__row--empty">
						<TableCell colSpan={columns.length}>{empty}</TableCell>
					</TableRow>
				) : (
					rows.map((row) => (
						<TableRow
							key={row.id}
							className="domain-rows__row"
							onClick={followRowLink}
						>
							{columns.map((column) => (
								<TableCell
									key={column.id}
									className={cellClassName(column)}
									data-priority={column.priority}
									title={column.title?.(row)}
								>
									{column.cell(row)}
								</TableCell>
							))}
						</TableRow>
					))
				)}
			</TableBody>
		</Table>
	</div>
);
```

- [ ] **Step 5: Create `domain-pager.tsx`**

```tsx
import { Button } from "@senly/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { ReactElement } from "react";

import type { CursorPager, CursorSearch, PageSize } from "../lib/cursor-pager";
import { isPageSize, PAGE_SIZES, showingLabel } from "../lib/cursor-pager";

export type DomainPagerProps = {
	pager: CursorPager;
	limit: number;
	/** Plural noun for the size control's name: "Customers per page". */
	noun: string;
	total?: number | undefined;
	pending: boolean;
	onPage: (patch: CursorSearch) => void;
	onLimit: (limit: PageSize) => void;
};

/**
 * The list's pager. It is absent while the first page loads and when the page
 * is empty: a blank range beside live controls tells the reader nothing.
 */
export const DomainPager = ({
	pager,
	limit,
	noun,
	total,
	pending,
	onPage,
	onLimit,
}: DomainPagerProps): ReactElement | null => {
	if (pending || pager.shown === 0) return null;
	return (
		<div className="domain-pager">
			<span className="domain-pager__range">{showingLabel(pager, total)}</span>
			<div className="domain-pager__controls">
				<Select
					value={String(limit)}
					onValueChange={(next: unknown) => {
						const size = Number(next);
						if (isPageSize(size)) onLimit(size);
					}}
				>
					<SelectTrigger
						className="domain-pager__size"
						aria-label={`${noun} per page`}
					>
						<SelectValue>
							{(selected: unknown) => `${String(selected)} per page`}
						</SelectValue>
					</SelectTrigger>
					<SelectContent>
						{PAGE_SIZES.map((size) => (
							<SelectItem key={size} value={String(size)}>
								{size} per page
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				<Button
					variant="outline"
					size="icon"
					aria-label="Previous page"
					disabled={pager.previous === null}
					focusableWhenDisabled
					onClick={() => {
						if (pager.previous !== null) onPage(pager.previous);
					}}
				>
					<ChevronLeft size={14} aria-hidden="true" />
				</Button>
				<Button
					variant="outline"
					size="icon"
					aria-label="Next page"
					disabled={pager.next === null}
					focusableWhenDisabled
					onClick={() => {
						if (pager.next !== null) onPage(pager.next);
					}}
				>
					<ChevronRight size={14} aria-hidden="true" />
				</Button>
			</div>
		</div>
	);
};
```

- [ ] **Step 6: Create `time-cell.tsx`, `status-badge.tsx` and `customer-cell.tsx`**

`time-cell.tsx`:

```tsx
import type { ReactElement } from "react";

import {
	formatListDate,
	formatListTime,
	listTimeTitle,
} from "../lib/domain-format";

/** Every list time: one format, the full local instant one hover away. */
export const TimeCell = ({
	iso,
	format = "datetime",
	prefix,
}: {
	iso: string | null;
	format?: "datetime" | "date";
	/** A word naming what the time is: "Due", "Renews", "Retry". */
	prefix?: string;
}): ReactElement => {
	if (iso === null) return <span className="domain-cell--muted">—</span>;
	const text = format === "date" ? formatListDate(iso) : formatListTime(iso);
	return (
		<time dateTime={iso} title={listTimeTitle(iso)}>
			{prefix === undefined ? text : `${prefix} ${text}`}
		</time>
	);
};
```

`status-badge.tsx`:

```tsx
import { Badge } from "@senly/ui/badge";
import type { ReactElement, ReactNode } from "react";

import type { StatusTone } from "../lib/domain-format";

/** A status word in its tone; the tone layer is `.domain-status[data-tone]`. */
export const StatusBadge = ({
	tone,
	title,
	children,
}: {
	tone: StatusTone;
	title?: string | undefined;
	children: ReactNode;
}): ReactElement => (
	<Badge
		variant="secondary"
		className="domain-status"
		data-tone={tone}
		title={title}
	>
		{children}
	</Badge>
);

/** A status cell: its badge(s), and a muted note such as "Cancels Jan 24". */
export const StatusCell = ({
	children,
	note,
}: {
	children: ReactNode;
	note?: ReactNode;
}): ReactElement => (
	<span className="domain-status-cell">
		{children}
		{note === undefined || note === null ? null : (
			<span className="domain-note">{note}</span>
		)}
	</span>
);
```

`customer-cell.tsx`:

```tsx
import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";

import { shortId } from "../lib/domain-format";
import { useCustomer } from "../lib/queries";
import { useDomainClient } from "../routes/customers/client";
import { customerName } from "../routes/customers/format";

/**
 * A row's customer: the name, linked to the person, or the short id when the
 * row names nobody. `lead` gives it foreground weight where it is the row's
 * first fact.
 */
export const CustomerCell = ({
	id,
	name,
	email,
	lead = false,
}: {
	id: string | null;
	name: string | null;
	email?: string | null | undefined;
	lead?: boolean;
}): ReactElement => {
	if (id === null) return <span className="domain-cell--muted">—</span>;
	const title = [name, email, id]
		.filter((part) => part !== null && part !== undefined)
		.join(" · ");
	return (
		<Link
			to="/customers/$id"
			params={{ id }}
			className={
				lead ? "domain-row-link domain-row-link--lead" : "domain-row-link"
			}
			title={title}
		>
			{name === null ? (
				<span className="domain-row-link__id" translate="no">
					{shortId(id)}
				</span>
			) : (
				<span className="domain-cell__clip">{name}</span>
			)}
		</Link>
	);
};

/**
 * The name a customer filter shows in chips and empty states, so they never
 * print a raw `cus_…` id. The short id stands in while the name loads.
 */
export const useCustomerLabel = (id: string | undefined): string | null => {
	const client = useDomainClient();
	const detail = useCustomer(client, id ?? "", id !== undefined);
	if (id === undefined) return null;
	return detail.data === undefined
		? shortId(id)
		: customerName(detail.data.customer);
};
```

- [ ] **Step 7: Create `delivery-columns.tsx`**

```tsx
import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";

import type { DeliverySummary } from "../../../src/lanes/domain/contract";
import { formatDuration, shortId, statusTone } from "../lib/domain-format";
import type { StatusTone } from "../lib/domain-format";
import { deliveryStatusLabel } from "../lib/domain-labels";
import { hostOf } from "../routes/webhooks/search";
import type { DomainColumn } from "./domain-columns";
import { StatusBadge } from "./status-badge";
import { TimeCell } from "./time-cell";

/** Which page a deliveries table sits on; the column equal to it is dropped. */
export type DeliveryScope = "all" | "endpoint" | "event";

/**
 * The response code's tone: a 2xx is the delivery landing, a 4xx/5xx the
 * endpoint refusing or failing; anything else (no response yet) stays quiet.
 */
export const responseCodeTone = (code: number | null): StatusTone => {
	if (code === null) return "neutral";
	if (code >= 200 && code < 300) return "positive";
	if (code >= 400 && code < 600) return "negative";
	return "neutral";
};

export const DeliveryStatusBadge = ({
	status,
}: {
	status: string;
}): ReactElement => (
	<StatusBadge tone={statusTone(status)}>
		{deliveryStatusLabel(status)}
	</StatusBadge>
);

export type DeliveryWhen = { kind: "retry" | "delivered"; at: string };

/**
 * The one time worth a column: when it will retry while retrying, and when it
 * landed once it has. The worker stamps `deliveredAt` only on a 2xx.
 */
export const deliveryWhen = (
	delivery: Pick<DeliverySummary, "status" | "nextRetryAt" | "deliveredAt">,
): DeliveryWhen | null => {
	if (delivery.status === "RETRYING" && delivery.nextRetryAt !== null) {
		return { kind: "retry", at: delivery.nextRetryAt };
	}
	if (delivery.status === "SUCCEEDED" && delivery.deliveredAt !== null) {
		return { kind: "delivered", at: delivery.deliveredAt };
	}
	return null;
};

const COUNT = new Intl.NumberFormat("en-US");

const muted = (): ReactElement => <span className="domain-cell--muted">—</span>;

export const deliveryColumns = (
	scope: DeliveryScope,
): DomainColumn<DeliverySummary>[] => {
	const event: DomainColumn<DeliverySummary> = {
		id: "event",
		header: "Event",
		kind: "id",
		priority: 1,
		title: (delivery) => delivery.eventType ?? delivery.eventId,
		cell: (delivery) => (
			<Link
				to="/webhook-deliveries/$id"
				params={{ id: delivery.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
				translate="no"
			>
				{delivery.eventType ?? shortId(delivery.eventId)}
			</Link>
		),
	};
	const endpoint: DomainColumn<DeliverySummary> =
		scope === "event"
			? {
					id: "endpoint",
					header: "Endpoint",
					kind: "text",
					priority: 1,
					title: (delivery) => delivery.url,
					cell: (delivery) => (
						<Link
							to="/webhook-deliveries/$id"
							params={{ id: delivery.id }}
							state={{ from: "list" }}
							className="domain-rows__link"
						>
							{hostOf(delivery.url)}
						</Link>
					),
				}
			: {
					id: "endpoint",
					header: "Endpoint",
					kind: "text",
					priority: 2,
					title: (delivery) => delivery.url,
					cell: (delivery) => (
						<Link
							to="/webhooks/$id"
							params={{ id: delivery.endpointId }}
							className="domain-row-link"
						>
							<span className="domain-cell__clip">{hostOf(delivery.url)}</span>
						</Link>
					),
				};
	const rest: DomainColumn<DeliverySummary>[] = [
		{
			id: "status",
			header: "Status",
			kind: "status",
			priority: 1,
			cell: (delivery) => <DeliveryStatusBadge status={delivery.status} />,
		},
		{
			id: "code",
			header: "Code",
			kind: "count",
			priority: 1,
			cell: (delivery) =>
				delivery.statusCode === null ? (
					muted()
				) : (
					<StatusBadge tone={responseCodeTone(delivery.statusCode)}>
						{delivery.statusCode}
					</StatusBadge>
				),
		},
		{
			id: "attempts",
			header: "Attempts",
			kind: "count",
			priority: 2,
			cell: (delivery) => COUNT.format(delivery.attempts),
		},
		{
			id: "duration",
			header: "Duration",
			kind: "count",
			priority: 3,
			cell: (delivery) => formatDuration(delivery.responseTimeMs),
		},
		{
			id: "when",
			header: "Next retry / Delivered",
			kind: "datetime",
			priority: 1,
			cell: (delivery) => {
				const when = deliveryWhen(delivery);
				if (when === null) return muted();
				return when.kind === "retry" ? (
					<TimeCell iso={when.at} prefix="Retry" />
				) : (
					<TimeCell iso={when.at} />
				);
			},
		},
		{
			id: "created",
			header: "Created",
			kind: "datetime",
			priority: 3,
			cell: (delivery) => <TimeCell iso={delivery.createdAt} />,
		},
	];
	if (scope === "endpoint") return [event, ...rest];
	if (scope === "event") return [endpoint, ...rest];
	return [event, endpoint, ...rest];
};
```

In `routes/webhooks/queue.tsx`, delete `responseCodeTone` (`:52-62`) and add `import { responseCodeTone } from "../../components/delivery-columns";`. `queue.tsx` lives until Task 18 deletes it.

- [ ] **Step 8: Past-due invoices in `invoices/detail.tsx`**

Replace `invoices/detail.tsx:68-96` with:

```tsx
/**
 * The status the SDK stores, never a claim that money moved: Paid is set
 * only after the provider confirms. Uncollectible is the one failure; Void
 * is a decision, so it stays quiet. An open invoice past its due date reads
 * "Past due" in the warning tone: the word changes too, so colour is not the
 * only signal.
 */
export const INVOICE_STATUSES: Record<
	InvoiceStatus,
	{ label: string; tone: StatusTone }
> = {
	DRAFT: { label: "Draft", tone: "neutral" },
	OPEN: { label: "Open", tone: "neutral" },
	PAID: { label: "Paid", tone: "positive" },
	VOID: { label: "Void", tone: "neutral" },
	UNCOLLECTIBLE: { label: "Uncollectible", tone: "negative" },
};

export const invoiceBadge = (
	status: InvoiceStatus,
	dueDate: string | null,
	now: Date,
): { label: string; tone: StatusTone } =>
	status === "OPEN" && isPastDue(dueDate, now)
		? { label: "Past due", tone: "warning" }
		: INVOICE_STATUSES[status];

export const InvoiceStatusBadge = ({
	status,
	dueDate = null,
}: {
	status: InvoiceStatus;
	dueDate?: string | null;
}): ReactElement => {
	const badge = invoiceBadge(status, dueDate, new Date());
	return <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>;
};
```

Add these imports: `isPastDue` (`../../lib/domain-format`) and `StatusBadge` (`../../components/status-badge`). Remove `Badge` from the imports only if nothing else in the file uses it.

- [ ] **Step 9: Compact related tables in `related-cards.tsx`**

- Both `<Table className="domain-related-table">` (`related-cards.tsx:50`, `:118`) become `<Table className="domain-related-table" density="compact">`.
- Replace the PI Created cell (`:86-88`, `title={intent.createdAt}` + `formatDate`) with `<TableCell><TimeCell iso={intent.createdAt} /></TableCell>`, and the timeline's Created cell likewise.
- Replace the PI status `<Badge … data-tone={statusTone(intent.status)}>` (`:74-81`) with `<StatusBadge tone={statusTone(intent.status)}>{PAYMENT_INTENT_STATUS_LABELS[intent.status]}</StatusBadge>`.
- Remove the `formatDate`/`formatDateTime` imports that end up unused.

- [ ] **Step 10: `domain.css` foundation**

In `domain.css:54-60` (`.domain-list`), add `container: domain-list / inline-size;`.

After `.domain-list__head` (`:62-67`) add:

```css
/*
 * A head with a heading area lays out in three areas: the title (and its
 * count or tabs), the tools, and the one primary action. Tools wrap inside
 * their own column, so Create never drops to a row of its own. Below a 40rem
 * list the title and Create share row 1 and the tools take the rows under it.
 * Heads without a heading area keep the flex layout above.
 */
.domain-list__head:has(> .domain-list__heading) {
	display: grid;
	grid-template-columns: auto minmax(0, 1fr) auto;
	grid-template-areas: "heading tools primary";
	align-items: start;
	gap: 10px 16px;
}

.domain-list__heading {
	grid-area: heading;
	display: flex;
	align-items: center;
	gap: 10px;
	min-width: 0;
	min-height: 32px;
}

.domain-list__head:has(> .domain-list__heading) .domain-list__tools {
	grid-area: tools;
}

.domain-list__primary {
	grid-area: primary;
	display: flex;
	align-items: center;
	gap: 6px;
	min-height: 32px;
}

@container domain-list (width < 40rem) {
	.domain-list__head:has(> .domain-list__heading) {
		grid-template-columns: minmax(0, 1fr) auto;
		grid-template-areas:
			"heading primary"
			"tools tools";
	}

	.domain-list__head:has(> .domain-list__heading) .domain-list__tools {
		justify-content: flex-start;
	}
}
```

- Change `.domain-rows` (`:202-208`) `flex: 1;` to `flex: 0 1 auto;`.
- Change `.domain-rows .senly-table__container` (`:231-236`) `flex: 1;` to `flex: 0 1 auto;`.
- Replace `.domain-rows__row td` (`:246-251`) with:

```css
.domain-rows__row td {
	font-variant-numeric: tabular-nums;
}

/* The pinned first header sits above both the sticky header row and the
 * pinned first cells. */
.domain-rows__table th:first-child {
	z-index: 2;
}

@container (width < 56rem) {
	.domain-rows__table [data-priority="3"] {
		display: none;
	}
}

@container (width < 40rem) {
	.domain-rows__table [data-priority="2"] {
		display: none;
	}
}

.domain-rows__row:has(.domain-rows__link) {
	cursor: pointer;
}
```

Append at the end of `domain.css`:

```css
/* Column kinds (`components/domain-columns.ts`). */
.domain-cell--mono {
	font-family: var(--senly-font-mono);
	font-size: var(--senly-text-sm);
}

.domain-cell--time {
	white-space: nowrap;
	color: var(--senly-color-muted-foreground);
}

.domain-cell__clip--short {
	max-width: 8rem;
}

/* Skeleton bars sized by kind, on the cell's own alignment edge. */
.domain-line[data-kind="id"] {
	width: 96px;
}

.domain-line[data-kind="text"] {
	width: 128px;
}

.domain-line[data-kind="money"] {
	width: 72px;
	margin-inline-start: auto;
}

.domain-line[data-kind="count"] {
	width: 32px;
	margin-inline-start: auto;
}

.domain-line[data-kind="status"] {
	width: 64px;
	height: 20px;
}

.domain-line[data-kind="date"] {
	width: 72px;
}

.domain-line[data-kind="datetime"] {
	width: 104px;
}

/* A status cell: badges and a muted note, on one line. */
.domain-status-cell {
	display: inline-flex;
	align-items: center;
	gap: 6px;
	white-space: nowrap;
}

.domain-status-cell > .domain-note {
	margin-left: 0;
}

/* A customer that leads its row reads as the row's handle, not metadata. */
.domain-row-link--lead {
	color: var(--senly-color-foreground);
	font-weight: 500;
}

/* The live tail's one-line nudge, shown only when frames are waiting. */
.domain-live-banner {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: 8px;
	min-height: 32px;
	font-size: var(--senly-text-sm);
	color: var(--senly-color-muted-foreground);
}
```

After `.domain-status[data-tone="negative"]` (the rule starting at `:957`) add:

```css
.domain-status[data-tone="warning"] {
	border-color: color-mix(in srgb, var(--senly-color-warning) 24%, transparent);
	background: var(--senly-color-warning-subtle);
	color: var(--senly-color-warning-subtle-foreground);
}

/* Settled and inactive states stay quieter than live ones. */
.domain-status[data-tone="neutral"] {
	color: var(--senly-color-muted-foreground);
}
```

- [ ] **Step 11: Run the tests**

After Main reports "Task 2 landed", run:
`bunx vitest run packages/studio/ui/tests/domain-columns.test.ts packages/studio/ui/tests/delivery-columns.test.ts packages/studio/ui/tests/invoice-status.test.ts packages/studio/ui/tests/webhooks-page.test.ts`
Expected: PASS.

- [ ] **Step 12: Commit**

```bash
git add packages/studio/ui/src/components packages/studio/ui/src/routes/domain.css packages/studio/ui/src/routes/invoices/detail.tsx packages/studio/ui/src/routes/webhooks/queue.tsx packages/studio/ui/tests/domain-columns.test.ts packages/studio/ui/tests/delivery-columns.test.ts packages/studio/ui/tests/invoice-status.test.ts packages/studio/ui/tests/webhooks-page.test.ts
git commit -m "feat(studio): add a shared column model for domain lists" -m "Each list hand-rolled its headers, skeleton, empty row, row click and pager, so alignment and narrow-width behaviour drifted page by page. One table derives them from typed columns; priority hiding keeps the identity, status, amount and time visible at 768."
```

---

### Task 4: Lane summary fields, page-size default and fixture shape

**Files:**

- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/src/lanes/domain/contract.ts`:
  - defaults `:31,44`;
  - enum block `:231-272`;
  - customer schemas `:171-229`;
  - PI and transaction summaries `:458-494`;
  - endpoint summary `:535-553`;
  - PI full `:631-643`;
  - delivery query `:1024-1080`;
  - product list `:1149-1165`;
  - invoice summary `:1805-1817`;
  - `invoiceStatusSchema` `:1782`;
  - `subscriptionStatusSchema` `:1990`.
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/src/lanes/domain/read.ts`:
  - `DomainContext` `:654-685`;
  - customer mappers `:898-916`;
  - `toPaymentIntentSummary`/`toTransactionSummary` `:929-955`;
  - `toInvoiceSummary` `:1219-1234`;
  - `readCustomers` `:1521-1539` and its search path `:1445-1514`;
  - `readPaymentIntents` `:1619-1638`, PI detail `:1677-1706`;
  - `readTransactions` `:1710-1730`, transaction detail `:1773`;
  - `readWebhookEndpoints` `:1857-1875`;
  - `readWebhookDeliveries` `:1913+`;
  - `readProducts` `:2131-2152` and product search `:2113`;
  - the other `toPaymentIntentSummary` callers `:2716`, `:3036`, `:3286`.
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/src/lanes/domain/index.ts:642` (pass `now`)
- Modify: `/home/selemondev/Work/senly-wt/tables/apps/studio-fixture/src/seed.ts:1241-1259` (PI metadata) and `:1802-1806` (shared receipt)
- Test:
  - Create `/home/selemondev/Work/senly-wt/tables/packages/studio/tests/domain-payments-mapping.test.ts`.
  - Modify `domain-reads-phase3.test.ts`, `domain-reads-catalog.test.ts`, `domain-reads-subscriptions.test.ts`, `domain-invoices-mapping.test.ts`.
  - Fix the literal-25 default assertions in the contract and route tests listed under "File ownership", and the route-test stub contexts that now need `countBy`/`findMany`.

**Interfaces:**

- Produces, contract:

  ```ts
  CUSTOMERS_LIMIT_DEFAULT = 50; DOMAIN_LIST_LIMIT_DEFAULT = 50
  customerSubscriptionSnapshotSchema / CustomerSubscriptionSnapshot = { id: string; status: SubscriptionStatus; productName: string | null }
  customerListRowSchema / CustomerListRow = CustomerSummary & { subscription: CustomerSubscriptionSnapshot | null; totalPaid: { amount: number; currency: string } }
  CustomerList = { data: CustomerListRow[]; hasMore: boolean }
  PaymentIntentSummary += { phoneNumber: string | null; receiptNumber: string | null; failureMessage: string | null; customerName: string | null }
  TransactionSummary += { providerReference: string; customerName: string | null }
  InvoiceSummary += { paidAt: string | null }
  productListRowSchema / ProductListRow = ProductSummary & { priceCount: number }; ProductList.data: ProductListRow[]
  webhookEndpointListRowSchema / WebhookEndpointListRow = WebhookEndpointSummary & { enabledEventCount: number; failedDeliveries24h: number }; WebhookEndpointList.data: WebhookEndpointListRow[]
  DeliveryListQueryInput += { createdAfter?: string }  // query string `created_after`
  CustomerSubscription.status: SubscriptionStatus; CustomerInvoice.status: InvoiceStatus
  ```

- Produces, read:

  ```ts
  receiptNumberOf(providerMetadata: unknown): string | null
  failureMessageOf(lastError: unknown): string | null
  toPaymentIntentSummary(intent: SdkPaymentIntentFull, customerName: string | null): PaymentIntentSummary
  toTransactionSummary(transaction: SdkTransactionFull, customerName: string | null): TransactionSummary
  readWebhookEndpoints(ctx, query, now: Date)
  ```

- [ ] **Step 1: Write the failing mapping test**

Create `packages/studio/tests/domain-payments-mapping.test.ts`:

```ts
import { describe, expect, it } from "vitest";

import {
	failureMessageOf,
	receiptNumberOf,
	toPaymentIntentSummary,
	toTransactionSummary,
} from "../src/lanes/domain/read";
import type {
	SdkPaymentIntentFull,
	SdkTransactionFull,
} from "../src/lanes/domain/read";

const intent: SdkPaymentIntentFull = {
	id: "pi_40050000-0001-4000-8000-000004c4b401",
	status: "SUCCEEDED",
	provider: "DARAJA",
	amount: 250_000,
	currency: "KES",
	customer_id: "cus_40010000-0007-4000-8000-0000000f4247",
	phone_number: "+254715343819",
	subscription_id: null,
	invoice_id: null,
	provider_transaction_id: "ws_CO_2600811",
	provider_metadata: {
		merchant_request_id: "29115-34620561-1",
		checkout_request_id: "ws_CO_2600811",
		provider_receipt_number: "Q2Z7NH",
	},
	idempotency_key: null,
	description: "Payment for order ACME-1001",
	last_error: null,
	metadata: null,
	completed_at: 1_767_600_000,
	canceled_at: null,
	created_at: 1_767_599_910,
	updated_at: 1_767_600_000,
};

describe("receiptNumberOf", () => {
	it("reads the worker's provider_receipt_number and nothing else", () => {
		expect(receiptNumberOf(intent.provider_metadata)).toBe("Q2Z7NH");
		expect(receiptNumberOf({ receiptNumber: "Q2Z7NH" })).toBeNull();
		expect(receiptNumberOf({ provider_receipt_number: "" })).toBeNull();
		expect(receiptNumberOf(null)).toBeNull();
		expect(receiptNumberOf("Q2Z7NH")).toBeNull();
	});
});

describe("failureMessageOf", () => {
	it("reads last_error.message when it is text", () => {
		expect(
			failureMessageOf({
				code: "provider_declined",
				message: "The subscriber has insufficient funds.",
			}),
		).toBe("The subscriber has insufficient funds.");
		expect(failureMessageOf({ code: "x" })).toBeNull();
		expect(failureMessageOf(null)).toBeNull();
	});
});

describe("toPaymentIntentSummary", () => {
	it("carries the phone, receipt, failure and the customer's name", () => {
		expect(toPaymentIntentSummary(intent, "Amina Achieng")).toMatchObject({
			phoneNumber: "+254715343819",
			receiptNumber: "Q2Z7NH",
			failureMessage: null,
			customerName: "Amina Achieng",
			description: "Payment for order ACME-1001",
		});
	});
});

describe("toTransactionSummary", () => {
	it("carries the provider reference and the customer's name", () => {
		const transaction: SdkTransactionFull = {
			id: "txn_40070000-0001-4000-8000-000004c4b401",
			customer_id: intent.customer_id,
			payment_intent_id: intent.id,
			amount: 250_000,
			type: "PAYMENT",
			status: "COMPLETED",
			payment_provider: "DARAJA",
			provider_reference: "DAR700013",
			provider_metadata: null,
			description: null,
			metadata: null,
			created_at: 1_767_600_060,
			updated_at: null,
		};
		expect(toTransactionSummary(transaction, null)).toMatchObject({
			providerReference: "DAR700013",
			customerName: null,
		});
	});
});
```

In `packages/studio/tests/domain-invoices-mapping.test.ts`, add `toInvoiceSummary` to the import from `../src/lanes/domain/read` (`:9-13`), then add after the `toInvoiceFull` describe, using the file's `draft` fixture (`:29-51`):

```ts
describe("toInvoiceSummary", () => {
	it("maps paid_at to an ISO paidAt, and null when unpaid", () => {
		expect(
			toInvoiceSummary(
				{ ...draft, status: "PAID", paid_at: CREATED + DAY },
				null,
			).paidAt,
		).toBe(new Date((CREATED + DAY) * 1000).toISOString());
		expect(toInvoiceSummary(draft, null).paidAt).toBeNull();
	});
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `bunx vitest run packages/studio/tests/domain-payments-mapping.test.ts packages/studio/tests/domain-invoices-mapping.test.ts`
Expected: FAIL (`receiptNumberOf` not exported; `paidAt` undefined).

- [ ] **Step 3: Contract changes**

- `contract.ts:31`: `CUSTOMERS_LIMIT_DEFAULT = 50`; `:44`: `DOMAIN_LIST_LIMIT_DEFAULT = 50`.
- Cut `invoiceStatusSchema` (and its type export) from `:1782` and `subscriptionStatusSchema` (and its type export) from `:1990`. Paste both, with their doc comments, at the end of the enum block after `deliveryTriggerSchema` (`:272`). Then:
  - `customerSubscriptionSchema.status` (`:196`) becomes `subscriptionStatusSchema`;
  - `customerInvoiceSchema.status` (`:220`) becomes `invoiceStatusSchema`.

  Those two schemas sit above the enum block, so move `customerSubscriptionSchema` and `customerInvoiceSchema` (`:194-229`) below the enum block too, keeping their order relative to `customerDetailSchema`.

- After `customerSummarySchema` (`:171-180`) add the snapshot and row schemas, and point `customerListSchema.data` at the row. Because `subscriptionStatusSchema` is defined in the enum block below, place these two new schemas and `customerListSchema` after that block as well:

```ts
/** The newest subscription a customer holds, as the list's Subscription cell shows it. */
export const customerSubscriptionSnapshotSchema = z.object({
	id: z.string(),
	status: subscriptionStatusSchema,
	productName: z.string().nullable(),
});
export type CustomerSubscriptionSnapshot = z.infer<
	typeof customerSubscriptionSnapshotSchema
>;

/**
 * A customer as the list row shows it: the summary, the newest subscription,
 * and what the customer has paid, the sum of COMPLETED PAYMENT transactions in
 * minor units. Read in batches for the whole page, never per row.
 */
export const customerListRowSchema = customerSummarySchema.extend({
	subscription: customerSubscriptionSnapshotSchema.nullable(),
	totalPaid: z.object({ amount: z.number().int(), currency: z.string() }),
});
export type CustomerListRow = z.infer<typeof customerListRowSchema>;
```

and `customerListSchema = z.object({ data: z.array(customerListRowSchema), hasMore: z.boolean() })`.

- `paymentIntentSummarySchema` (`:458-468`): add after `customerId`:

```ts
	/** The customer's display name, null when the row names nobody. */
	customerName: z.string().nullable(),
	/** The M-Pesa MSISDN the push went to. */
	phoneNumber: z.string().nullable(),
	/** `provider_metadata.provider_receipt_number`, set once M-Pesa confirms. */
	receiptNumber: z.string().nullable(),
	/** `last_error.message`, for a FAILED intent's status tooltip. */
	failureMessage: z.string().nullable(),
```

and delete `phoneNumber: z.string().nullable(),` from `paymentIntentFullSchema` (`:632`).

- `transactionSummarySchema` (`:482-494`): add `customerName: z.string().nullable(),` after `customerId`, and `providerReference: z.string(),` after `provider`. If `transactionFullSchema` (`:663-668`) also declares `providerReference`, delete it there.
- `invoiceSummarySchema` (`:1805-1817`): add `paidAt: z.string().nullable(),` after `dueDate`.
- After `productSummarySchema` (`:1149-1158`):

```ts
/** A product as the list row shows it: the summary and its active price count. */
export const productListRowSchema = productSummarySchema.extend({
	priceCount: z.number().int(),
});
export type ProductListRow = z.infer<typeof productListRowSchema>;
```

and `productListSchema.data` becomes `z.array(productListRowSchema)`.

- After `webhookEndpointSummarySchema` (`:535-546`):

```ts
/**
 * An endpoint as the list row shows it. `enabledEventCount` is 0 for an
 * endpoint that listens to every event; `failedDeliveries24h` counts FAILED
 * deliveries created in the 24 hours before the read.
 */
export const webhookEndpointListRowSchema = webhookEndpointSummarySchema.extend(
	{
		enabledEventCount: z.number().int(),
		failedDeliveries24h: z.number().int(),
	},
);
export type WebhookEndpointListRow = z.infer<
	typeof webhookEndpointListRowSchema
>;
```

and `webhookEndpointListSchema.data` becomes `z.array(webhookEndpointListRowSchema)`.

- `deliveryListQuerySchema` (`:1024-1041`): add `createdAfter: z.iso.datetime().optional(),` after `status`. In `encodeDeliveryListQuery` add `if (query.createdAfter !== undefined) params.set("created_after", query.createdAfter);`. In `decodeDeliveryListQuery` add `createdAfter: params.get("created_after") ?? undefined,`.

- [ ] **Step 4: Read changes**

Add to `DomainContext.adapter` (`read.ts:655-685`):

```ts
		countBy(data: {
			model: "prices" | "webhook_deliveries";
			groupBy: string;
			where?: DomainWhere[];
		}): Promise<Array<{ key: string | number; count: number }>>;
		findMany(data: {
			model: "transactions";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<TransactionAmountRow>>>;
		findMany(data: {
			model: "subscriptions";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<SubscriptionSnapshotRow>>>;
		findMany(data: {
			model: "subscription_items";
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}): Promise<Array<Partial<SubscriptionItemRow>>>;
```

and above `DomainContext` the row types:

```ts
/** The `transactions` columns Total paid reads: bare uuid, minor units. */
type TransactionAmountRow = { customer_id: string; amount: number };
/** The `subscriptions` columns the customer snapshot reads. */
type SubscriptionSnapshotRow = {
	id: string;
	customer_id: string;
	status: string;
	created_at: Date;
};
/** The `subscription_items` columns the snapshot's product read needs. */
type SubscriptionItemRow = {
	id: string;
	subscription_id: string;
	price_id: string;
	created_at: Date;
};
```

Replace `toPaymentIntentSummary` and `toTransactionSummary` (`read.ts:929-955`) with:

```ts
/** A text field of a passthrough JSON object, or null when absent or blank. */
const textAt = (value: unknown, key: string): string | null => {
	if (value === null || typeof value !== "object") return null;
	const field: unknown = Reflect.get(value, key);
	return typeof field === "string" && field.trim() !== "" ? field : null;
};

/** The M-Pesa receipt the worker writes when the callback confirms the push. */
export const receiptNumberOf = (providerMetadata: unknown): string | null =>
	textAt(providerMetadata, "provider_receipt_number");

/** The failure's own words, from `last_error.message`. */
export const failureMessageOf = (lastError: unknown): string | null =>
	textAt(lastError, "message");

export const toPaymentIntentSummary = (
	intent: SdkPaymentIntentFull,
	customerName: string | null,
): PaymentIntentSummary => ({
	id: intent.id,
	status: intent.status as PaymentIntentSummary["status"],
	provider: intent.provider,
	amount: intent.amount,
	currency: intent.currency,
	customerId: intent.customer_id,
	customerName,
	phoneNumber: intent.phone_number === "" ? null : intent.phone_number,
	receiptNumber: receiptNumberOf(intent.provider_metadata),
	failureMessage: failureMessageOf(intent.last_error),
	description: intent.description,
	createdAt: isoFromUnix(intent.created_at),
});

export const toTransactionSummary = (
	transaction: SdkTransactionFull,
	customerName: string | null,
): TransactionSummary => ({
	id: transaction.id,
	type: transaction.type as TransactionSummary["type"],
	status: transaction.status as TransactionSummary["status"],
	customerId: transaction.customer_id,
	customerName,
	paymentIntentId: transaction.payment_intent_id,
	amount: transaction.amount,
	currency: TRANSACTION_CURRENCY,
	provider: transaction.payment_provider,
	providerReference: transaction.provider_reference,
	description: transaction.description,
	createdAt: isoFromUnix(transaction.created_at),
});
```

Beside `toInvoiceSummaries` (`read.ts:2606-2617`) add the two page helpers:

```ts
/** A page of intents with their customers named: one customer read a page. */
const toPaymentIntentSummaries = async (
	ctx: DomainContext,
	intents: SdkPaymentIntentFull[],
): Promise<PaymentIntentSummary[]> => {
	const names = await readCustomerNames(
		ctx,
		intents.map((intent) => intent.customer_id),
	);
	return intents.map((intent) =>
		toPaymentIntentSummary(intent, names.get(intent.customer_id) ?? null),
	);
};

/** A page of transactions with their customers named: one customer read a page. */
const toTransactionSummaries = async (
	ctx: DomainContext,
	transactions: SdkTransactionFull[],
): Promise<TransactionSummary[]> => {
	const names = await readCustomerNames(
		ctx,
		transactions.map((transaction) => transaction.customer_id),
	);
	return transactions.map((transaction) =>
		toTransactionSummary(
			transaction,
			names.get(transaction.customer_id) ?? null,
		),
	);
};
```

Every caller passes names through these:

- `readPaymentIntents` (`:1635`): `data: await toPaymentIntentSummaries(ctx, page.data)`.
- PI detail (`:1679`): `...(await toPaymentIntentSummaries(ctx, [intent]))[0]`. Because the spread needs a value, bind it first: `const [summary] = await toPaymentIntentSummaries(ctx, [intent]);`, then `...summary`; throw if undefined. Delete the detail's own `phoneNumber: intent.phone_number,` line, since the summary carries it. The detail's transactions `.map(toTransactionSummary)` (`:1701`) becomes `await toTransactionSummaries(ctx, sorted)`.
- `readTransactions` (`:1727`) and the transaction detail (`:1773`): the same pattern.
- `:2716` (invoice detail's intents), `:3036` (subscription detail's intents) and `:3286` (checkout detail's intent): use `toPaymentIntentSummaries`; for the single intent, `intent === null ? null : (await toPaymentIntentSummaries(ctx, [intent]))[0] ?? null`.

`toInvoiceSummary` (`:1219-1234`): add `paidAt: isoOrNull(invoice.paid_at),` after `dueDate`.

Customer mappers (`:898-916`): in `toSubscription` cast `status: subscription.status as SubscriptionStatus`, and in `toInvoice` cast `status: invoice.status as InvoiceStatus`. Import the `InvoiceStatus` type if missing.

Add the snapshot read next to `readCustomerNames`:

```ts
/** What counts as paid: money that arrived, not refunds or pending pushes. */
const PAID_TRANSACTION = { status: "COMPLETED", type: "PAYMENT" } as const;

type CustomerSnapshot = Pick<CustomerListRow, "subscription" | "totalPaid">;

/**
 * Each listed customer's newest subscription (status and first item's
 * product) and what they have paid. Batched over the page: one transactions
 * read, and one read each for subscriptions, their items, the items' prices
 * and those prices' product names. The adapter has a grouped count but no
 * grouped sum, so Total paid is summed here from the page's rows.
 */
const readCustomerSnapshots = async (
	ctx: DomainContext,
	customerIds: string[],
): Promise<Map<string, CustomerSnapshot>> => {
	const snapshots = new Map<string, CustomerSnapshot>(
		customerIds.map((id) => [
			id,
			{
				subscription: null,
				totalPaid: { amount: 0, currency: TRANSACTION_CURRENCY },
			},
		]),
	);
	if (customerIds.length === 0) return snapshots;
	const bare = customerIds.map((id) => id.slice(CUSTOMER_ID_PREFIX.length));
	const owned: DomainWhere = {
		field: "customer_id",
		value: bare,
		operator: "in",
	};

	const [payments, subscriptions] = await Promise.all([
		ctx.adapter.findMany({
			model: "transactions",
			where: [
				owned,
				{ field: "status", value: PAID_TRANSACTION.status },
				{ field: "type", value: PAID_TRANSACTION.type },
			],
		}),
		ctx.adapter.findMany({
			model: "subscriptions",
			where: [owned],
			sortBy: { field: "created_at", direction: "desc" },
		}),
	]);

	for (const payment of payments) {
		if (payment.customer_id === undefined || payment.amount === undefined)
			continue;
		const snapshot = snapshots.get(
			`${CUSTOMER_ID_PREFIX}${payment.customer_id}`,
		);
		if (snapshot !== undefined) snapshot.totalPaid.amount += payment.amount;
	}

	// Rows arrive newest first, so the first one per customer is its newest.
	const newest = new Map<string, SubscriptionSnapshotRow>();
	for (const row of subscriptions) {
		if (
			row.id === undefined ||
			row.customer_id === undefined ||
			row.status === undefined
		)
			continue;
		if (row.created_at === undefined || newest.has(row.customer_id)) continue;
		newest.set(row.customer_id, row as SubscriptionSnapshotRow);
	}
	const subscriptionIds = [...newest.values()].map((row) => row.id);
	const items =
		subscriptionIds.length === 0
			? []
			: await ctx.adapter.findMany({
					model: "subscription_items",
					where: [
						{
							field: "subscription_id",
							value: subscriptionIds,
							operator: "in",
						},
					],
				});
	// The plan a row shows is the first item's, as `itemsInOrder` decides it.
	const firstItem = new Map<string, SubscriptionItemRow>();
	for (const item of items) {
		if (
			item.id === undefined ||
			item.subscription_id === undefined ||
			item.price_id === undefined ||
			item.created_at === undefined
		) {
			continue;
		}
		const current = firstItem.get(item.subscription_id);
		const candidate = item as SubscriptionItemRow;
		if (
			current === undefined ||
			candidate.created_at.getTime() < current.created_at.getTime() ||
			(candidate.created_at.getTime() === current.created_at.getTime() &&
				candidate.id.localeCompare(current.id) < 0)
		) {
			firstItem.set(item.subscription_id, candidate);
		}
	}
	const priceIds = [
		...new Set([...firstItem.values()].map((item) => item.price_id)),
	];
	const prices =
		priceIds.length === 0
			? []
			: await ctx.adapter.findMany({
					model: "prices",
					where: [{ field: "id", value: priceIds, operator: "in" }],
					limit: priceIds.length,
				});
	const productOfPrice = new Map(
		prices.flatMap((price) =>
			price.id === undefined || price.product_id === undefined
				? []
				: [[price.id, `${PRODUCT_ID_PREFIX}${price.product_id}`] as const],
		),
	);
	const productNames = await readProductNames(ctx, [
		...productOfPrice.values(),
	]);

	for (const [customerUuid, row] of newest) {
		const snapshot = snapshots.get(`${CUSTOMER_ID_PREFIX}${customerUuid}`);
		if (snapshot === undefined) continue;
		const item = firstItem.get(row.id);
		const productId =
			item === undefined ? undefined : productOfPrice.get(item.price_id);
		snapshot.subscription = {
			id: `${SUBSCRIPTION_ID_PREFIX}${row.id}`,
			status: row.status as SubscriptionStatus,
			productName:
				productId === undefined ? null : (productNames.get(productId) ?? null),
		};
	}
	return snapshots;
};
```

`CUSTOMER_ID_PREFIX`, `PRODUCT_ID_PREFIX` and `SUBSCRIPTION_ID_PREFIX` are module consts declared later in the file. They are read when the function runs, not when it is declared, so declaration order is fine.

`readCustomers` (`:1521-1539`): both branches build `CustomerSummary[]` first (`page.data.map(toCustomerSummary)`, or `cut.rows.map(rowToCustomerSummary)` in `searchCustomers`), then pass them through:

```ts
const withSnapshots = async (
	ctx: DomainContext,
	customers: CustomerSummary[],
): Promise<CustomerListRow[]> => {
	const snapshots = await readCustomerSnapshots(
		ctx,
		customers.map((customer) => customer.id),
	);
	return customers.map((customer) => ({
		...customer,
		subscription: snapshots.get(customer.id)?.subscription ?? null,
		totalPaid: snapshots.get(customer.id)?.totalPaid ?? {
			amount: 0,
			currency: TRANSACTION_CURRENCY,
		},
	}));
};
```

`searchCustomers` returns `data: await withSnapshots(ctx, cut.rows.map(rowToCustomerSummary))`, and the listed branch `data: await withSnapshots(ctx, page.data.map(toCustomerSummary))`.

Products. Add:

```ts
/** Active prices per product on the page: one grouped count. Archive sets `active = false`. */
const readPriceCounts = async (
	ctx: DomainContext,
	productIds: string[],
): Promise<Map<string, number>> => {
	if (productIds.length === 0) return new Map();
	const groups = await ctx.adapter.countBy({
		model: "prices",
		groupBy: "product_id",
		where: [
			{
				field: "product_id",
				value: productIds.map((id) => id.slice(PRODUCT_ID_PREFIX.length)),
				operator: "in",
			},
			{ field: "active", value: true },
		],
	});
	return new Map(
		groups.map((group) => [
			`${PRODUCT_ID_PREFIX}${String(group.key)}`,
			group.count,
		]),
	);
};

const withPriceCounts = async (
	ctx: DomainContext,
	products: ProductSummary[],
): Promise<ProductListRow[]> => {
	const counts = await readPriceCounts(
		ctx,
		products.map((product) => product.id),
	);
	return products.map((product) => ({
		...product,
		priceCount: counts.get(product.id) ?? 0,
	}));
};
```

`readProducts` (`:2149`) and the product search path (`:2113`) return `data: await withPriceCounts(ctx, …summaries)`.

Endpoints. Add:

```ts
/** FAILED deliveries per endpoint since `since`: one grouped count for the page. */
const readFailedDeliveryCounts = async (
	ctx: DomainContext,
	endpointIds: string[],
	since: Date,
): Promise<Map<string, number>> => {
	if (endpointIds.length === 0) return new Map();
	const groups = await ctx.adapter.countBy({
		model: "webhook_deliveries",
		groupBy: "endpoint_id",
		where: [
			{
				field: "endpoint_id",
				value: endpointIds.map((id) => id.slice(ENDPOINT_ID_PREFIX.length)),
				operator: "in",
			},
			{ field: "status", value: STATUS.failedWebhook },
			{ field: "created_at", value: since, operator: "gte" },
		],
	});
	return new Map(
		groups.map((group) => [
			`${ENDPOINT_ID_PREFIX}${String(group.key)}`,
			group.count,
		]),
	);
};
```

`readWebhookEndpoints(ctx, query, now: Date)` (`:1857-1875`):

```ts
const failed = await readFailedDeliveryCounts(
	ctx,
	page.data.map((endpoint) => endpoint.id),
	new Date(now.getTime() - OVERVIEW_WINDOW_MS),
);
return {
	data: page.data.map((endpoint) => ({
		...toEndpointSummary(endpoint),
		enabledEventCount: endpoint.enabled_events.length,
		failedDeliveries24h: failed.get(endpoint.id) ?? 0,
	})),
	hasMore: page.has_more,
};
```

In `index.ts:642`: `return run((ctx) => readWebhookEndpoints(ctx, parsed.data, new Date()));`.

Deliveries window, in `readWebhookDeliveries` (`:1913+`). Replace the single SDK call and return with:

```ts
const createdAfter =
	query.createdAfter === undefined ? null : Date.parse(query.createdAfter);
// Forward pages over-fetch one row: ids are uuidv7, so creation order is id
// order, and a row past the window proves nothing older belongs to it.
const forward = query.endingBefore === undefined;
const fetch = createdAfter !== null && forward ? query.limit + 1 : query.limit;
const page = await ctx.internalAdapter.listWebhookDeliveries(
	fetch,
	query.startingAfter,
	query.endingBefore,
	where,
);
if (createdAfter === null) {
	return { data: page.data.map(toDeliverySummary), hasMore: page.has_more };
}
const kept = page.data.filter(
	(delivery) => delivery.created_at * 1000 >= createdAfter,
);
if (!forward)
	return { data: kept.map(toDeliverySummary), hasMore: page.has_more };
return {
	data: kept.slice(0, query.limit).map(toDeliverySummary),
	hasMore: kept.length > query.limit,
};
```

Here `where` is the function's existing filter object.

- [ ] **Step 5: Integration cases**

`domain-reads-phase3.test.ts`, after the existing "filters the intent list…" test:

```ts
it("names each intent's customer and carries its phone", async () => {
	const page = await readPaymentIntents(
		ctx,
		paymentIntentListQuerySchema.parse({}),
	);
	expect(page.data[0]?.customerName).toBe("Ada Lovelace");
	expect(page.data[0]?.phoneNumber).toBe("+254700000001");
});

it("names each transaction's customer and carries its provider reference", async () => {
	const page = await readTransactions(
		ctx,
		transactionListQuerySchema.parse({}),
	);
	const oldest = page.data.find((row) => row.id === `txn_${TXN[0]}`);
	expect(oldest?.customerName).toBe("Ada Lovelace");
	expect(oldest?.providerReference).toBe("DAR-REF-0000");
});

it("counts each endpoint's events and its failed deliveries in the last 24 hours", async () => {
	const page = await readWebhookEndpoints(
		ctx,
		webhookEndpointListQuerySchema.parse({}),
		at(2 * HOUR),
	);
	const active = page.data.find((row) => row.id === `we_${WE_ACTIVE}`);
	const inactive = page.data.find((row) => row.id === `we_${WE_INACTIVE}`);
	expect(active?.enabledEventCount).toBe(1);
	expect(active?.failedDeliveries24h).toBe(1);
	expect(inactive?.failedDeliveries24h).toBe(0);
	const later = await readWebhookEndpoints(
		ctx,
		webhookEndpointListQuerySchema.parse({}),
		at(30 * HOUR),
	);
	expect(
		later.data.find((row) => row.id === `we_${WE_ACTIVE}`)?.failedDeliveries24h,
	).toBe(0);
});

it("cuts the deliveries list at createdAfter and ends the walk there", async () => {
	const windowed = await readWebhookDeliveries(
		ctx,
		deliveryListQuerySchema.parse({
			limit: 2,
			createdAfter: at(90 * MINUTE + SECOND).toISOString(),
		}),
	);
	expect(windowed.data.map((row) => row.id)).toEqual([
		`whd_${WHD[2]}`,
		`whd_${WHD[1]}`,
	]);
	expect(windowed.hasMore).toBe(false);
	const narrow = await readWebhookDeliveries(
		ctx,
		deliveryListQuerySchema.parse({
			limit: 1,
			createdAfter: at(90 * MINUTE + SECOND).toISOString(),
		}),
	);
	expect(narrow.data.map((row) => row.id)).toEqual([`whd_${WHD[2]}`]);
	expect(narrow.hasMore).toBe(true);
});
```

Import `transactionListQuerySchema` from the contract. Update the file's two existing `readWebhookEndpoints(` calls (`:640`, `:650`) to pass `at(2 * HOUR)` as the third argument.

`domain-reads-catalog.test.ts`, a new `it` in the products describe:

```ts
it("counts each product's active prices only", async () => {
	const page = await list({ limit: 100 });
	const count = (name: string) =>
		page.data.find((row) => row.id === ids[name])?.priceCount;
	// Starter kit: its default price and `prices.active`; the inactive and archived ones do not count.
	expect(count("Starter kit")).toBe(2);
	// Pro plan: graduated and metered; both archived prices do not count.
	expect(count("Pro plan")).toBe(2);
	expect(count("Travel Kit")).toBe(0);
});
```

`domain-reads-subscriptions.test.ts`:

- Import `readCustomers` from `../src/lanes/domain/read` and `customerListQuerySchema` from the contract.
- In `beforeAll`, after the payment-intent loop (`:271-285`):

```ts
// Ada has two completed payments, a pending one and a completed
// refund: only the completed payments count as paid.
for (const [amount, type, status] of [
	[2_500, "PAYMENT", "COMPLETED"],
	[1_000, "PAYMENT", "COMPLETED"],
	[700, "PAYMENT", "PENDING"],
	[500, "REFUND", "COMPLETED"],
] as const) {
	await kit.pool.query(
		`insert into transactions
					 (id, customer_id, payment_intent_id, amount, currency, type, status,
					  payment_provider, provider_reference, created_at, updated_at)
					 values (gen_random_uuid(), $1, $2, $3, 'KES', $4, $5, 'DARAJA', 'SEED', now(), now())`,
		[rowId(ada), rowId(intents[0] ?? ""), amount, type, status],
	);
}
```

and the cases:

```ts
it("snapshots each customer's newest subscription and what they have paid", async () => {
	const subscriptions = await list({});
	const statusOf = (id: string) =>
		subscriptions.data.find((row) => row.id === id)?.status;
	const page = await readCustomers(ctx, customerListQuerySchema.parse({}));
	const adaRow = page.data.find((row) => row.id === ada);
	const bobRow = page.data.find((row) => row.id === bob);
	expect(adaRow?.subscription).toEqual({
		id: sub("bare"),
		status: statusOf(sub("bare")),
		productName: null,
	});
	expect(adaRow?.totalPaid).toEqual({ amount: 3_500, currency: "KES" });
	expect(bobRow?.subscription).toEqual({
		id: sub("trial"),
		status: "TRIALING",
		productName: "Legacy",
	});
	expect(bobRow?.totalPaid).toEqual({ amount: 0, currency: "KES" });
});

it("carries the same snapshot on a searched page", async () => {
	const page = await readCustomers(
		ctx,
		customerListQuerySchema.parse({ search: "ada@" }),
	);
	expect(page.data[0]?.totalPaid.amount).toBe(3_500);
	expect(page.data[0]?.subscription?.id).toBe(sub("bare"));
});
```

- [ ] **Step 6: Fixture shape**

In `seed.ts`, above `seedPaymentIntents` (`:1208`), add:

```ts
/** One intent's M-Pesa receipt, shared with its transaction's metadata. */
const receiptFor = (i: number) =>
	`Q${(5_000_000 + i * 37).toString(36).toUpperCase()}`;

/**
 * `provider_metadata` as the worker writes it: the STK push's two ids once
 * the push is accepted (`worker.ts:400-406`), plus the callback body and the
 * receipt once it succeeds (`worker.ts:651-656`).
 */
const intentProviderMetadata = (i: number, status: IntentStatus) => {
	if (status === "REQUIRES_CONFIRMATION") return null;
	const ids = {
		merchant_request_id: `29115-34620561-${i}`,
		checkout_request_id: `ws_CO_${(2_600_000 + i * 811).toString()}`,
	};
	if (status === "SUCCEEDED") {
		return {
			MerchantRequestID: ids.merchant_request_id,
			CheckoutRequestID: ids.checkout_request_id,
			ResultCode: 0,
			ResultDesc: "The service request is processed successfully.",
			...ids,
			provider_receipt_number: receiptFor(i),
		};
	}
	if (status === "FAILED") {
		return {
			...ids,
			ResultCode: 1,
			ResultDesc: "The balance is insufficient for the transaction.",
		};
	}
	return ids;
};
```

In the row (`:1250-1259`), replace the `provider_transaction_id` expression and the `JSON.stringify({ provider: "DARAJA", stkPush: … })` block with:

```ts
			status === "REQUIRES_CONFIRMATION"
				? null
				: `ws_CO_${(2_600_000 + i * 811).toString()}`,
			JSON.stringify(intentProviderMetadata(i, status)),
```

`JSON.stringify(null)` is the string `"null"`, which inserts a JSON null. If the column rejects it, pass `null` itself when `intentProviderMetadata` returns null.

In `seedTransactions` (`:1803`), replace the inline receipt with `receiptNumber: receiptFor(i),`.

- [ ] **Step 7: Fix what the defaults and context types break**

Run: `bunx vitest run packages/studio/tests packages/studio/ui/tests/checkout-sessions-search.test.ts packages/studio/ui/tests/customers-search.test.ts packages/studio/ui/tests/events-page.test.ts packages/studio/ui/tests/invoices-page.test.ts packages/studio/ui/tests/meters-search.test.ts packages/studio/ui/tests/payment-intents-page.test.ts`

For each failure:

- **A default limit of 25 parsed or derived from an empty query** (e.g. `domain-catalog-contract.test.ts:55,310`, `domain-checkout-contract.test.ts:40`, `domain-phase3-contract.test.ts:117`, `domain-routes-*.test.ts` `args: [{ limit: 25 }]`, and the UI `initial…Search` assertions): change the expected value to 50. Leave literals the test passes in as input.
- **A stub `DomainContext` in a routes test** that now hits `adapter.countBy` or `adapter.findMany({ model: "transactions" | "subscriptions" | "subscription_items" })`: give the stub `countBy: async () => []` and a `findMany` that returns `[]` for those models.
- **A test reading `phoneNumber` only from the PI detail:** unchanged; the summary carries it now.

Expected after fixes: PASS. Integration suites skip with "Docker is not available" when Docker is absent; report that rather than claiming them.

- [ ] **Step 8: Commit**

```bash
git add packages/studio/src/lanes/domain packages/studio/tests apps/studio-fixture/src/seed.ts packages/studio/ui/tests/checkout-sessions-search.test.ts packages/studio/ui/tests/customers-search.test.ts packages/studio/ui/tests/events-page.test.ts packages/studio/ui/tests/invoices-page.test.ts packages/studio/ui/tests/meters-search.test.ts packages/studio/ui/tests/payment-intents-page.test.ts
git commit -m "feat(studio): add list summary fields and page lists 50 at a time" -m "Payment lists showed bare customer ids and no M-Pesa identifiers, and customers, products and endpoints had no per-row summary. Each summary is one batched read per page, measured under 400ms on the fixture. The fixture's intent metadata now has the worker's real shape so the receipt column has data."
```

---

### Task 5: Shell: forget-pairing confirm, Not Found page, hard-reload hotkey, persisted rail

**Files:**

- Create: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/shell/forget-pairing-dialog.tsx`
- Create: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/shell/not-found.tsx`
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/shell/root-layout.tsx`:
  - `:79` (`REFRESH_HOTKEY`);
  - `:485` (`railOpen`);
  - `:545-581` (palette actions);
  - `:700-712` (settings `onUnpair`).
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/router.tsx:443-448`
- Test: none new. The flag's parsing is tested in Task 2; the rest is wiring, verified by driving the app.

**Interfaces:**

- Consumes (Task 2): `usePersistedFlag`, `RAIL_OPEN_KEY`.
- Produces: `ForgetPairingDialog({ open, onOpenChange, onConfirm })`, `NotFoundPage()`.

- [ ] **Step 1: Create `forget-pairing-dialog.tsx`**

```tsx
import {
	AlertDialog,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@senly/ui/alert-dialog";
import { Button } from "@senly/ui/button";
import type { ReactElement } from "react";

/**
 * Forgetting drops the session token, and getting back needs the connector's
 * printed link: one Enter in the palette must not do that unasked. Focus
 * opens on Cancel, the least destructive choice.
 */
export const ForgetPairingDialog = ({
	open,
	onOpenChange,
	onConfirm,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onConfirm: () => void;
}): ReactElement => (
	<AlertDialog open={open} onOpenChange={onOpenChange}>
		<AlertDialogContent>
			<AlertDialogHeader>
				<AlertDialogTitle>Forget this pairing?</AlertDialogTitle>
				<AlertDialogDescription>
					Studio will need the connector's pairing link again to reconnect.
				</AlertDialogDescription>
			</AlertDialogHeader>
			<AlertDialogFooter>
				<AlertDialogClose render={<Button variant="outline" size="sm" />}>
					Cancel
				</AlertDialogClose>
				<Button
					variant="destructive"
					size="sm"
					onClick={() => {
						onOpenChange(false);
						onConfirm();
					}}
				>
					Forget pairing
				</Button>
			</AlertDialogFooter>
		</AlertDialogContent>
	</AlertDialog>
);
```

- [ ] **Step 2: Create `not-found.tsx`**

```tsx
import { buttonVariants } from "@senly/ui/button";
import { Link, useLocation } from "@tanstack/react-router";
import type { ReactElement } from "react";

import { initialCustomersSearch } from "../routes/customers/search";

/** A route nothing matches: say where the reader is and give one way out. */
export const NotFoundPage = (): ReactElement => {
	const { pathname } = useLocation();
	return (
		<div className="studio-state">
			<h1 className="studio-state__title" tabIndex={-1}>
				Page not found
			</h1>
			<p className="studio-state__body">
				Nothing lives at <code translate="no">{pathname}</code>.
			</p>
			<Link
				to="/customers"
				search={initialCustomersSearch}
				className={buttonVariants({ variant: "outline" })}
			>
				Go to customers
			</Link>
		</div>
	);
};
```

- [ ] **Step 3: Register it in `router.tsx`**

Import `NotFoundPage` from `./shell/not-found`, and add `defaultNotFoundComponent: NotFoundPage,` to the `createRouter({ … })` options (`router.tsx:444-448`).

- [ ] **Step 4: `root-layout.tsx` changes**

1. Delete `const REFRESH_HOTKEY …` (`:79`) and the `hotkey: REFRESH_HOTKEY,` line in the "Refresh connector status" action (`:552`).
2. Replace `const [railOpen, setRailOpen] = useState(true);` (`:485`) with `const [railOpen, setRailOpen] = usePersistedFlag(RAIL_OPEN_KEY, true);`, importing both from `../lib/persisted-flag`.
3. In the connected shell that registers the palette actions (`:545-581`), add `const [confirmingUnpair, setConfirmingUnpair] = useState(false);`. Change the `connector.unpair` action to `label: "Forget pairing…"` and `run: () => setConfirmingUnpair(true)`.
4. Where that shell passes `onUnpair={onUnpair}` to the settings menu (`:709`), pass `onUnpair={() => setConfirmingUnpair(true)}`.
5. Render `<ForgetPairingDialog open={confirmingUnpair} onOpenChange={setConfirmingUnpair} onConfirm={onUnpair} />` next to the shell's other dialogs.
6. Leave the bare-frame error states (`:597`, `connection-states.tsx`) calling `onUnpair` directly: there the pairing is already broken.

- [ ] **Step 5: Smoke it**

Run the app (Measurement kit setup), then check:

1. `Ctrl+K`, type "Forget", Enter: the dialog opens and `document.activeElement.textContent === "Cancel"`. Escape closes it and the pairing stays.
2. Open `/nope-route`: one `h1` reads "Page not found", and "Go to customers" lands on `/customers`.
3. Collapse the rail, reload: content `x` stays at the collapsed position.
4. Dispatch a `keydown` for Ctrl+Shift+R on `body`: `defaultPrevented` is `false`.

- [ ] **Step 6: Commit**

```bash
git add packages/studio/ui/src/shell packages/studio/ui/src/router.tsx
git commit -m "fix(studio): confirm before forgetting a pairing and add a Not Found page" -m "Forget pairing ran on one Enter in the palette and left the user hunting for the connector's link. Unknown paths rendered the router's bare default. Ctrl+Shift+R no longer shadows the browser's hard reload, and the rail remembers being collapsed."
```

---

### Task 6: Database explorer: content-sized columns, quiet JSON cells, persisted layout, console timestamps

**Files:**

- Create: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/components/data-grid-width.ts`
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/components/cell-text.ts:50` (export `bareType`; add `middleEllipsis`)
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/components/data-grid.tsx`: `layoutWidths` `:115-157`, the sizing memo `:215-218`, the key handler `:421-427`
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/components/data-grid.css:166-190`
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/components/cell-value.tsx`: the JSON `PopoverTrigger` `:65-70`, and the plain cell path `:214-245`
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/database/layout.tsx:64,188`
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/src/lanes/database/contract.ts:283-311`, `run.ts:721-900` and every other `StatementResult` literal in `run.ts`
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/database/console/results-view.ts:85`, `console/results.tsx:375`
- Test: Create `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/tests/data-grid-width.test.ts`; Modify `packages/studio/tests/database-run.test.ts`, `ui/tests/console-results-view.test.ts`, `ui/tests/console-results.test.tsx`

**Interfaces:**

- Consumes (Task 2): `usePersistedFlag`, `TABLE_LIST_COLLAPSED_KEY`.
- Produces:

  ```ts
  initialColumnWidth(column: { header: string; dataType: string | null }, samples: readonly string[]): number
  middleEllipsis(value: string): string
  bareType(dataType: string): string  // now exported
  StatementResult.columnTypes: (string | null)[]
  ```

- [ ] **Step 1: Write the failing tests**

`ui/tests/data-grid-width.test.ts`:

```ts
import { describe, expect, it } from "vitest";

import { middleEllipsis } from "../src/components/cell-text";
import { initialColumnWidth } from "../src/components/data-grid-width";

describe("initialColumnWidth", () => {
	it("gives fixed-shape types their own width, but never less than the name needs", () => {
		expect(initialColumnWidth({ header: "id", dataType: "uuid" }, [])).toBe(
			120,
		);
		expect(
			initialColumnWidth({ header: "payment_method_id", dataType: "uuid" }, []),
		).toBe(159);
		expect(
			initialColumnWidth({ header: "deleted", dataType: "boolean" }, []),
		).toBe(89);
		expect(
			initialColumnWidth(
				{ header: "created_at", dataType: "timestamp with time zone" },
				[],
			),
		).toBe(168);
		expect(
			initialColumnWidth({ header: "metadata", dataType: "jsonb" }, []),
		).toBe(240);
	});

	it("sizes text to its 90th-percentile value, clamped to 64–360", () => {
		expect(
			initialColumnWidth(
				{ header: "first_name", dataType: "character varying" },
				["Amina", "Achieng"],
			),
		).toBe(110);
		expect(
			initialColumnWidth({ header: "email", dataType: "character varying" }, [
				"amina.achieng@example.com",
			]),
		).toBe(204);
		expect(
			initialColumnWidth({ header: "notes", dataType: "text" }, [
				"x".repeat(200),
			]),
		).toBe(360);
		expect(initialColumnWidth({ header: "n", dataType: null }, ["1"])).toBe(64);
	});
});

describe("middleEllipsis", () => {
	it("keeps a uuid's head and tail, where seeded ids differ", () => {
		expect(middleEllipsis("40010000-0000-4000-8000-0000000f4267")).toBe(
			"4001…4267",
		);
		expect(middleEllipsis("short")).toBe("short");
	});
});
```

The expected numbers follow from Step 3:

- header width = ceil(chars × 7) + 24 + 16; "payment_method_id" is 17 chars, so 159;
- "deleted" is 7 chars, so 89, which beats boolean's 72;
- "first_name" is 10 chars, so 110, which beats the samples' ceil(7 × 7.2) + 24 = 75;
- the email is 25 chars, so ceil(25 × 7.2) + 24 = 204.

Add to `packages/studio/tests/database-run.test.ts`, inside the `describe("console runs", …)` block (`:533`), using the file's `fakeExecutor`, `houseKeeping` and `request` helpers (`:465-518`):

```ts
it("types a column the driver answered with timestamps, and leaves the rest untyped", async () => {
	const { executor } = fakeExecutor((text) => {
		const house = houseKeeping(text);
		if (house !== null) return house;
		return {
			rows: [{ at: new Date("2026-01-05T09:00:00.000Z"), n: 1, s: null }],
			fields: ["at", "n", "s"],
		};
	});

	const result = await runQuery({
		executor,
		request: request({ sql: "select now() as at, 1 as n, null as s" }),
		signal: new AbortController().signal,
	});

	expect(result.statements[0]?.columnTypes).toEqual([
		"timestamp with time zone",
		null,
		null,
	]);
});
```

This runs on the fake executor, so it needs no Docker.

- [ ] **Step 2: Run them to see them fail**

Run: `bunx vitest run packages/studio/ui/tests/data-grid-width.test.ts packages/studio/tests/database-run.test.ts`
Expected: FAIL (module missing; `columnTypes` undefined).

- [ ] **Step 3: Implement the width helpers**

In `cell-text.ts`, change `const bareType` (`:50`) to `export const bareType`, and add:

```ts
/** `4001…4267`: a uuid's head and tail, where seeded and v7 ids differ. */
export const middleEllipsis = (value: string): string =>
	value.length <= 12 ? value : `${value.slice(0, 4)}…${value.slice(-4)}`;
```

Create `data-grid-width.ts`:

```ts
import { bareType, isTimestampType } from "./cell-text";

const WIDTH_MIN = 64;
const WIDTH_MAX = 360;
/** Monospace 12px advances 7.2px; the 12px sans header averages about 7. */
const CELL_CHAR = 7.2;
const HEADER_CHAR = 7;
const CELL_PADDING = 24;
const SORT_ICON = 16;

/** Types whose rendered shape is fixed: the uuid shows as `4001…4267`. */
const TYPE_WIDTHS: Record<string, number> = {
	uuid: 120,
	bool: 72,
	boolean: 72,
	json: 240,
	jsonb: 240,
};
const TIMESTAMP_WIDTH = 168;

const clamp = (width: number): number =>
	Math.min(WIDTH_MAX, Math.max(WIDTH_MIN, width));

/**
 * A column's first width, from what it holds instead of one constant: the
 * name always fits; fixed-shape types take their shape's width; anything else
 * takes its 90th-percentile sample, so one long value does not widen it.
 */
export const initialColumnWidth = (
	column: { header: string; dataType: string | null },
	samples: readonly string[],
): number => {
	const name =
		Math.ceil(column.header.length * HEADER_CHAR) + CELL_PADDING + SORT_ICON;
	if (column.dataType !== null) {
		if (isTimestampType(column.dataType))
			return clamp(Math.max(TIMESTAMP_WIDTH, name));
		const fixed = TYPE_WIDTHS[bareType(column.dataType)];
		if (fixed !== undefined) return clamp(Math.max(fixed, name));
	}
	const lengths = samples.map((sample) => sample.length).sort((a, b) => a - b);
	const p90 =
		lengths.length === 0
			? 0
			: (lengths[Math.ceil(lengths.length * 0.9) - 1] ?? 0);
	return clamp(Math.max(name, Math.ceil(p90 * CELL_CHAR) + CELL_PADDING));
};
```

- [ ] **Step 4: Use them in `DataGrid`**

- `layoutWidths` (`:115`) gains a fourth parameter `initial: Record<string, number>`, and its fallback `pinned[column.id] ?? DEFAULT_COLUMN_WIDTH` becomes `pinned[column.id] ?? initial[column.id] ?? DEFAULT_COLUMN_WIDTH` (both at `:122` and `:154`).
- In `DataGrid`, before `columnSizing`, add:

```tsx
// Measured once per column set from the rows first shown with it, so paging
// or refetching never makes the columns jump. A ref keyed by the column ids
// holds the result across renders.
const columnsKey = columns.map((column) => column.id).join("\u0000");
const widthCache = useRef<{
	key: string;
	widths: Record<string, number>;
} | null>(null);
if (widthCache.current?.key !== columnsKey) {
	widthCache.current = {
		key: columnsKey,
		widths: Object.fromEntries(
			columns.map((column, index) => [
				column.id,
				initialColumnWidth(
					column,
					rows
						.slice(0, 50)
						.map((row) => cellToClipboardText(row[index] ?? null)),
				),
			]),
		),
	};
}
const initialWidths = widthCache.current.widths;
```

- Pass `initialWidths` to `layoutWidths`, and add it to the memo deps.
- In `handleKeyDown`'s switch (`:396-427`), add before `default`:

```tsx
			case " ": {
				// JSON cells are not tab stops; Space on the active cell opens one.
				const cell = activeCellId === undefined ? null : document.getElementById(activeCellId);
				const trigger = cell?.querySelector<HTMLElement>("[data-cell-popover]");
				if (trigger === null || trigger === undefined) return;
				event.preventDefault();
				trigger.click();
				return;
			}
```

`activeCellId` is computed after the handler at `:439-442`; move that computation above `handleKeyDown`.

- [ ] **Step 5: Quiet JSON triggers, uuid ellipsis and header weight**

- `cell-value.tsx:65-70`: the `PopoverTrigger` gets `tabIndex={-1}` and `data-cell-popover=""`.
- In the plain text path (`:229-245`), when `dataType !== null && bareType(dataType) === "uuid" && typeof value === "string"`, render `middleEllipsis(value)` with `title={value}`.
- `data-grid.css`:

```css
.senly-grid__head-name {
	flex: 0 0 auto;
	max-width: 100%;
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	color: var(--senly-color-foreground);
}

.senly-grid__head-type {
	flex: 0 1 auto;
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	font-family: var(--senly-font-mono);
	color: var(--senly-color-muted-foreground);
}
```

The first rule replaces `:166-172`. The second replaces the `.senly-grid__head-type` rule at `:178`; keep any font-size declaration it already had.

- [ ] **Step 6: Persisted table list and earlier fold**

In `database/layout.tsx`:

- `const COMPACT_SHELL_WIDTH = 880;`, and update its doc comment to say the table list folds below an 880px shell, i.e. at 1024 with the rail docked.
- `const [collapsed, setCollapsed] = usePersistedFlag(TABLE_LIST_COLLAPSED_KEY, false);`, imported from `../../lib/persisted-flag`.

- [ ] **Step 7: Console column types**

`lanes/database/contract.ts`, in `statementResultSchema` after `columns`:

```ts
	/**
	 * One per column: "timestamp with time zone" for a column the driver
	 * answered with timestamps, else null. Derived from values because a
	 * kysely connection reports no field types.
	 */
	columnTypes: z.array(z.string().nullable()),
```

In `run.ts`, next to `columnsOf` (`:722`):

```ts
/** A column is a timestamp when every value the driver returned for it was a Date. */
const columnTypesOf = (
	rows: readonly (readonly unknown[])[],
	width: number,
): (string | null)[] =>
	Array.from({ length: width }, (_, index) => {
		let seen = false;
		for (const row of rows) {
			const value = row[index];
			if (value === null || value === undefined) continue;
			if (!(value instanceof Date)) return null;
			seen = true;
		}
		return seen ? "timestamp with time zone" : null;
	});
```

Then set `columnTypes` on every `StatementResult` literal in `run.ts`:

- the rows results (`:795`, `:861`, and the one built near `:1540`): `columnTypes: columnTypesOf(page.rows, columns.length)`, using that site's driver rows variable;
- the explain result (`:873`): `columnTypes: [null]`;
- the write results whose `columns` is `[]`: `columnTypes: []`.

Find them all with `grep -n 'kind: "' packages/studio/src/lanes/database/run.ts`.

`console/results-view.ts:85` and `console/results.tsx:375`: `dataType: statement.columnTypes[index] ?? null`. Use whatever variable names the surrounding code gives the statement and the column index.

In `ui/tests/console-results-view.test.ts` and `ui/tests/console-results.test.tsx`, every hand-built statement result gains a `columnTypes` array of `null`s, one per column.

- [ ] **Step 8: Run the tests**

Run: `bunx vitest run packages/studio/ui/tests/data-grid-width.test.ts packages/studio/tests/database-run.test.ts packages/studio/ui/tests/console-results-view.test.ts packages/studio/ui/tests/console-results.test.tsx`
Expected: PASS (the database suite skips without Docker; report it).

- [ ] **Step 9: Commit**

```bash
git add packages/studio/ui/src/components/data-grid-width.ts packages/studio/ui/src/components/cell-text.ts packages/studio/ui/src/components/data-grid.tsx packages/studio/ui/src/components/data-grid.css packages/studio/ui/src/components/cell-value.tsx packages/studio/ui/src/routes/database packages/studio/src/lanes/database packages/studio/tests/database-run.test.ts packages/studio/ui/tests/data-grid-width.test.ts packages/studio/ui/tests/console-results-view.test.ts packages/studio/ui/tests/console-results.test.tsx
git commit -m "fix(studio): size explorer columns to their content" -m "Every column was 180px, so a 1024 window showed 2 of 12 columns and uuids clipped to identical prefixes. JSON cells were each a tab stop, the table list and rail forgot their state on reload, and console timestamps stayed raw ISO because results carried no column types."
```

---

### Wave 1 verification (orchestrator, after Tasks 1–6 land)

- [ ] **Step 1:** Run the project checks once:

  ```
  bun run --cwd packages/ui check-types && bun run --cwd packages/studio check-types && bun run --cwd apps/studio-fixture check-types
  bunx oxlint packages/studio packages/ui apps/studio-fixture
  bunx vitest run packages/ui/tests packages/studio/tests packages/studio/ui/tests
  ```

  Expected: no type errors, no lint errors, all tests pass (Docker-gated suites pass or report skipped).

- [ ] **Step 2:** Reseed (`bun run seed` in `apps/studio-fixture`), start the connector and dev UI, then dispatch one read-only verification agent per surface:
  - **(a) Explorer:** `/database/customers` at 1440 and 1024:
    - fully visible columns;
    - `[data-cell-popover]` tabIndex;
    - Space opens a JSON popover;
    - console `select id, created_at from customers limit 3` shows `2025-12-25 …`-style timestamps, not ISO;
    - the table list starts folded at 1024 and persists across reload.
  - **(b) Shell:** the Task 5 smoke list in both themes, and the forget dialog's measured contrast.
  - **(c) Lane timing:** in the dev UI, load `/customers?limit=100`, `/products?limit=100`, `/webhooks?limit=100`, `/payment-intents?limit=100` and `/transactions?limit=100` five times each. Report the median of `laneTiming("domain/customers")` (and the others); each must be < 400ms.
  - **(d) Unmigrated lists:**
    - `/customers` and `/transactions` still render;
    - row height is 40px (the 44px override is gone);
    - `/meters` `lastRowToPager ≤ 32`;
    - no page overflow at 320/768/1024/1440.
- [ ] **Step 3:** Record the numbers in the wave report. Any failure goes back to its task's owner before wave 2 starts.

---

# Wave 2 (twelve tasks in parallel, after the wave 1 verification)

Every task here follows the **List page contract** in Global Constraints and the column table in the spec section it cites. The column arrays below are the code to write; the spec table is their rationale. Within this wave a task never edits another task's files or `domain.css`. A missing CSS rule is a message to Main, who queues it for Task 19.

Wave 1 names every task uses:

- `DomainColumn`, `DomainListTable`, `DomainEmpty`, `DomainPager`;
- `TimeCell`, `StatusBadge`, `StatusCell`, `CustomerCell`, `useCustomerLabel`;
- `deliveryColumns`, `DeliveryStatusBadge`;
- `formatListDate`, `formatRelativeTime`, `listTimeTitle`, `statusTone`;
- the `domain-labels` maps, `emptyFilterCopy`, `ListFilter`, `pageSizeField`, `firstPage`, `cursorPager`.

---

### Task 7: Customers list and detail (spec §3.4, §4.1)

**Files:**

- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/customers/search.ts:3-39`
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/customers/list.tsx` (whole page per the contract)
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/customers/detail.tsx:501-655` (related cards)
- Test: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/tests/customers-search.test.ts`, `customer-detail-phase3.test.ts`

**Interfaces:**

- Consumes: `CustomerListRow` (Task 4), `SubscriptionStatusBadge` (`routes/subscriptions/detail.tsx`, unchanged signature), `InvoiceStatusBadge({ status, dueDate })` (Task 3), `TRANSACTION_STATUS_LABELS` and `TRANSACTION_TYPE_LABELS` (Task 2).
- Produces: `customersSearchSchema` with `limit: pageSizeField`; `initialCustomersSearch` unchanged in shape.

- [ ] **Step 1: Search schema**

In `customers/search.ts`:

- delete `PAGE_SIZES` (`:17`) and the `CUSTOMERS_LIMIT_MAX` import;
- import `pageSizeField` from `../../lib/cursor-pager`;
- set `limit: pageSizeField,` in `customersSearchSchema`.

In `customers-search.test.ts`, delete any case asserting that an off-menu limit (e.g. `limit: "10"`) is kept; the shared `pageSizeField` test owns healing now. Keep the `customerQueryFromSearch` cases.

- [ ] **Step 2: Columns**

In `customers/list.tsx`, replace `HEADERS` with:

```tsx
const CUSTOMER_COLUMNS: ReadonlyArray<DomainColumn<CustomerListRow>> = [
	{
		id: "name",
		header: "Name",
		kind: "text",
		priority: 1,
		className: "domain-rows__name",
		title: (customer) => customerName(customer),
		cell: (customer) => (
			<Link
				to="/customers/$id"
				params={{ id: customer.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
			>
				{customerName(customer)}
			</Link>
		),
	},
	{
		id: "email",
		header: "Email",
		kind: "text",
		priority: 1,
		title: (customer) => customer.email ?? undefined,
		cell: (customer) => (
			<span className="domain-cell__clip">{orDash(customer.email)}</span>
		),
	},
	{
		id: "subscription",
		header: "Subscription",
		kind: "status",
		priority: 2,
		title: (customer) => customer.subscription?.productName ?? undefined,
		cell: (customer) =>
			customer.subscription === null ? (
				<span className="domain-cell--muted">—</span>
			) : (
				<StatusCell
					note={
						customer.subscription.productName === null ? null : (
							<span className="domain-cell__clip domain-cell__clip--short">
								{customer.subscription.productName}
							</span>
						)
					}
				>
					<SubscriptionStatusBadge status={customer.subscription.status} />
				</StatusCell>
			),
	},
	{
		id: "totalPaid",
		header: "Total paid",
		kind: "money",
		priority: 2,
		cell: (customer) =>
			customer.totalPaid.amount === 0 ? (
				<span className="domain-cell--muted">—</span>
			) : (
				formatMoney(customer.totalPaid.amount, customer.totalPaid.currency)
			),
	},
	{
		id: "phone",
		header: "Phone",
		kind: "text",
		priority: 3,
		cell: (customer) => (
			<span translate="no">{orDash(customer.phoneNumber)}</span>
		),
	},
	{
		id: "externalId",
		header: "External ID",
		kind: "id",
		priority: 3,
		className: "domain-cell--muted",
		cell: (customer) => (
			<span translate="no">{orDash(customer.externalId)}</span>
		),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		cell: (customer) => <TimeCell iso={customer.createdAt} />,
	},
];
```

- [ ] **Step 3: Page**

Rebuild `CustomersListPage` on the contract:

- **Filters:** `const filters: ListFilter[] = committed === "" ? [] : [{ kind: "term", label: "search", value: committed }];` and `emptyFilterCopy("customers", filters)`. With no filters the empty state is "No customers yet" / "Customers appear here as soon as your app creates them.".
- **`clearFilters`:** `box.clear`.
- **Heading:** the h1 "Customers" and its count `Badge`.
- **Tools:** the search group and Refresh.
- **Primary:** the existing "Create customer" button, moved out of tools unchanged.
- **Pager:** `total={committed === "" ? total : undefined}`, `noun="Customers"`.
- **Cleanup:** delete `openCustomer`, `SKELETON_ROWS`, the skeleton, empty and row JSX, and the pager JSX.

- [ ] **Step 4: Detail related cards**

In `customers/detail.tsx`:

- **Subscriptions card:** each status cell (`:517-524`) becomes `<SubscriptionStatusBadge status={subscription.status} />`.
- **Transactions card:**
  - each status cell (`:586-593`) becomes `<StatusBadge tone={statusTone(transaction.status)}>{TRANSACTION_STATUS_LABELS[transaction.status]}</StatusBadge>`;
  - its Type cell renders `TRANSACTION_TYPE_LABELS[transaction.type]`.
- **Invoices card:**
  - each status cell (`:632-639`) becomes `<InvoiceStatusBadge status={invoice.status} dueDate={invoice.dueDate} />`;
  - delete the ID column (head and cells), leaving Invoice number, Status, Total, Amount due, Due date, Created.
- **Every card:**
  - each `<Table>` gets `density="compact"`;
  - each Created cell becomes `<TableCell><TimeCell iso={row.createdAt} /></TableCell>`, where `row` is that card's row variable;
  - the Due date cell becomes `<TimeCell iso={invoice.dueDate} format="date" />`.
- Remove imports that end up unused.

- [ ] **Step 5: Run the tests**

Run: `bunx vitest run packages/studio/ui/tests/customers-search.test.ts packages/studio/ui/tests/customer-detail-phase3.test.ts packages/studio/ui/tests/customers-format.test.ts`
Expected: PASS. If `customer-detail-phase3.test.ts` asserts raw status text or the invoice ID column, change those assertions to the labels ("Trialing", "Completed", "Void") and drop the ID one.

- [ ] **Step 6: Commit**

```bash
git add packages/studio/ui/src/routes/customers packages/studio/ui/tests/customers-search.test.ts packages/studio/ui/tests/customer-detail-phase3.test.ts
git commit -m "feat(studio): show each customer's subscription and total paid" -m "A reader could not tell a paying customer from an empty one without opening each. The customer detail also showed raw enums (TRIALING, VOID) and an invoice ID column that scrolled the card sideways at 1024."
```

---

### Task 8: Subscriptions list and detail header (spec §3.5, §4.1)

**Files:**

- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/subscriptions/format.ts` (add helpers)
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/subscriptions/search.ts`, `list.tsx`, `detail.tsx:494-509`
- Test: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/tests/subscriptions-page.test.ts`, `subscriptions-search.test.ts`

**Interfaces:**

- Produces, in `subscriptions/format.ts`:

  ```ts
  formatPlanAmount(plan: SubscriptionPlan | null): string
  subscriptionStatusNote(row: Pick<SubscriptionSummary, "status" | "cancelAtPeriodEnd" | "currentPeriodEnd" | "trialEnd">, now: Date): string | null
  periodEnd(row: Pick<SubscriptionSummary, "status" | "cancelAtPeriodEnd" | "canceledAt" | "currentPeriodEnd">): { prefix: "Ended" | "Ends" | "Renews"; at: string } | null
  ```

- [ ] **Step 1: Write the failing tests**

Append to `ui/tests/subscriptions-page.test.ts`, adding `formatPlanAmount`, `periodEnd` and `subscriptionStatusNote` to its import from `../src/routes/subscriptions/format`:

```ts
const local = (y: number, m: number, d: number): string =>
	new Date(y, m, d, 12).toISOString();
const NOW = new Date(2026, 9, 1, 12);
const plan = {
	productName: "Pro",
	unitAmount: 450_000,
	currency: "KES",
	interval: "MONTH",
	intervalCount: 1,
};

describe("formatPlanAmount", () => {
	it("joins the amount and its cadence", () => {
		expect(formatPlanAmount(plan)).toBe("KES 4,500.00 / month");
		expect(formatPlanAmount({ ...plan, intervalCount: 3 })).toBe(
			"KES 4,500.00 / 3 months",
		);
		expect(formatPlanAmount({ ...plan, interval: null })).toBe("KES 4,500.00");
		expect(formatPlanAmount(null)).toBe("—");
	});
});

describe("subscriptionStatusNote", () => {
	const row = {
		status: "ACTIVE" as const,
		cancelAtPeriodEnd: false,
		currentPeriodEnd: local(2026, 9, 24),
		trialEnd: null,
	};
	it("says when a cancelling subscription ends, then when a trial ends", () => {
		expect(
			subscriptionStatusNote({ ...row, cancelAtPeriodEnd: true }, NOW),
		).toBe("Cancels Oct 24");
		expect(
			subscriptionStatusNote(
				{ ...row, status: "TRIALING", trialEnd: local(2026, 9, 9) },
				NOW,
			),
		).toBe("Trial ends Oct 9");
		expect(subscriptionStatusNote(row, NOW)).toBeNull();
	});
});

describe("periodEnd", () => {
	const row = {
		status: "ACTIVE" as const,
		cancelAtPeriodEnd: false,
		canceledAt: null,
		currentPeriodEnd: local(2026, 9, 24),
	};
	it("labels the period end by what happens then", () => {
		expect(periodEnd(row)).toEqual({
			prefix: "Renews",
			at: row.currentPeriodEnd,
		});
		expect(periodEnd({ ...row, cancelAtPeriodEnd: true })?.prefix).toBe("Ends");
		expect(
			periodEnd({ ...row, status: "CANCELED", canceledAt: local(2026, 8, 2) }),
		).toEqual({
			prefix: "Ended",
			at: local(2026, 8, 2),
		});
		expect(periodEnd({ ...row, currentPeriodEnd: null })).toBeNull();
	});
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `bunx vitest run packages/studio/ui/tests/subscriptions-page.test.ts`
Expected: FAIL (exports missing).

- [ ] **Step 3: Implement the helpers in `subscriptions/format.ts`**

```ts
/** "KES 4,500.00 / month", "/ 3 months"; the amount alone when it does not recur. */
export const formatPlanAmount = (plan: SubscriptionPlan | null): string => {
	if (plan === null) return "—";
	const amount = formatBilledAmount(plan);
	if (plan.interval === null) return amount;
	const lowered = plan.interval.toLowerCase();
	const [one, many] = INTERVAL_NAMES[plan.interval] ?? [lowered, `${lowered}s`];
	const count = plan.intervalCount ?? 1;
	return count === 1 ? `${amount} / ${one}` : `${amount} / ${count} ${many}`;
};

/** The status cell's note: when a cancelling plan stops, or a trial ends. */
export const subscriptionStatusNote = (
	row: Pick<
		SubscriptionSummary,
		"status" | "cancelAtPeriodEnd" | "currentPeriodEnd" | "trialEnd"
	>,
	now: Date,
): string | null => {
	if (
		row.status !== "CANCELED" &&
		row.cancelAtPeriodEnd &&
		row.currentPeriodEnd !== null
	) {
		return `Cancels ${formatListDate(row.currentPeriodEnd, now)}`;
	}
	if (row.status === "TRIALING" && row.trialEnd !== null) {
		return `Trial ends ${formatListDate(row.trialEnd, now)}`;
	}
	return null;
};

/** What happens at the period's end, so the cell says "Renews", not just a date. */
export const periodEnd = (
	row: Pick<
		SubscriptionSummary,
		"status" | "cancelAtPeriodEnd" | "canceledAt" | "currentPeriodEnd"
	>,
): { prefix: "Ended" | "Ends" | "Renews"; at: string } | null => {
	if (row.status === "CANCELED") {
		const at = row.canceledAt ?? row.currentPeriodEnd;
		return at === null ? null : { prefix: "Ended", at };
	}
	if (row.currentPeriodEnd === null) return null;
	return {
		prefix: row.cancelAtPeriodEnd ? "Ends" : "Renews",
		at: row.currentPeriodEnd,
	};
};
```

Import `SubscriptionPlan` and `SubscriptionSummary` types from the contract, and `formatListDate` from `../../lib/domain-format`.

- [ ] **Step 4: Search schema**

In `subscriptions/search.ts`: `limit: pageSizeField,`, and delete `PAGE_SIZES` and its imports. In `subscriptions-search.test.ts`, delete any case pinning an off-menu limit.

- [ ] **Step 5: Columns**

Replace the list's `HEADERS` (`subscriptions/list.tsx:45-53`):

```tsx
const subscriptionColumns = (
	now: Date,
): ReadonlyArray<DomainColumn<SubscriptionSummary>> => [
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 1,
		cell: (row) => (
			<CustomerCell id={row.customerId} name={row.customerName} lead />
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (row) => (
			<StatusCell note={subscriptionStatusNote(row, now)}>
				<SubscriptionStatusBadge status={row.status} />
			</StatusCell>
		),
	},
	{
		id: "product",
		header: "Product",
		kind: "text",
		priority: 1,
		title: (row) => row.plan?.productName ?? row.id,
		cell: (row) => (
			<Link
				to="/subscriptions/$id"
				params={{ id: row.id }}
				state={{ from: "list" }}
				className="domain-rows__link domain-cell__clip"
			>
				{row.plan === null ? (
					<span className="domain-row-link__id" translate="no">
						{shortId(row.id)}
					</span>
				) : (
					row.plan.productName
				)}
			</Link>
		),
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (row) => formatPlanAmount(row.plan),
	},
	{
		id: "collection",
		header: "Collection",
		kind: "text",
		priority: 3,
		cell: (row) => COLLECTION_METHOD_LABELS[row.collectionMethod],
	},
	{
		id: "periodEnd",
		header: "Period end",
		kind: "date",
		priority: 2,
		cell: (row) => {
			const end = periodEnd(row);
			return end === null ? (
				<span className="domain-cell--muted">—</span>
			) : (
				<TimeCell iso={end.at} format="date" prefix={end.prefix} />
			);
		},
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		cell: (row) => <TimeCell iso={row.createdAt} />,
	},
];
```

`COLLECTION_METHOD_LABELS` comes from `../invoices/write-form`. In the page: `const columns = useMemo(() => subscriptionColumns(new Date()), []);`.

- [ ] **Step 6: Page**

Rebuild on the contract.

- **Filters:**

  ```ts
  [
  	...(search.status === undefined
  		? []
  		: [
  				{
  					kind: "value",
  					label: "status",
  					value: SUBSCRIPTION_STATUS_LABELS[search.status],
  				},
  			]),
  	...(customerLabel === null
  		? []
  		: [{ kind: "value", label: "customer", value: customerLabel }]),
  ];
  ```

  where `const customerLabel = useCustomerLabel(search.customer);` and `ListFilter` types the entries.

- **Status Select:** `aria-label={STATUS_FILTER_LABEL}`, first item `ALL_STATUSES_LABEL`.
- **Pager:** `noun="Subscriptions"`.
- **Cleanup:** delete the hand-written customer cell (`:263-282`), `BillingCell`, `HEADERS`, the skeleton and the pager JSX.

- [ ] **Step 7: Detail header**

In `subscriptions/detail.tsx:494-509`:

- the `<h1>` holding the raw id becomes `<h1 className="domain-detail__title" tabIndex={-1}>{`${subscription.customerName ?? shortId(subscription.customerId)} · ${subscription.plan?.productName ?? shortId(subscription.id)}`}</h1>`, keeping the existing h1 class if it differs;
- the meta row holds `<SubscriptionStatusBadge status={subscription.status} />`, `<span className="domain-detail__stamp">{formatPlanAmount(subscription.plan)}</span>`, the existing `IdChip`, and the existing Created stamp;
- the id appears only in the `IdChip`.

- [ ] **Step 8: Run the tests**

Run: `bunx vitest run packages/studio/ui/tests/subscriptions-page.test.ts packages/studio/ui/tests/subscriptions-search.test.ts packages/studio/ui/tests/subscription-actions.test.ts`
Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add packages/studio/ui/src/routes/subscriptions packages/studio/ui/tests/subscriptions-page.test.ts packages/studio/ui/tests/subscriptions-search.test.ts
git commit -m "feat(studio): fold subscription booleans into the status and amount cells" -m "The Cancels at period end column was 200px of dashes, and price and billing split one fact over two columns. The detail header showed the raw 40-character id twice instead of who pays for what."
```

---

### Task 9: Invoices list and detail header (spec §3.6, §4.1)

**Files:**

- Create: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/invoices/format.ts`
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/invoices/search.ts`, `list.tsx`, `detail.tsx:549-556` (header only; the badge landed in Task 3)
- Test: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/tests/invoices-page.test.ts`

**Interfaces:**

- Consumes: `InvoiceSummary.paidAt` (Task 4), `invoiceBadge`/`InvoiceStatusBadge` (Task 3).
- Produces:

  ```ts
  dueOrPaid(invoice: Pick<InvoiceSummary, "status" | "paidAt" | "dueDate">): { prefix: "Paid" | "Due"; at: string } | null
  showsAmountDue(status: InvoiceStatus): boolean
  ```

- [ ] **Step 1: Write the failing tests**

Append to `ui/tests/invoices-page.test.ts`:

```ts
import { dueOrPaid, showsAmountDue } from "../src/routes/invoices/format";

describe("dueOrPaid", () => {
	const at = "2026-01-20T09:00:00.000Z";
	it("names a paid invoice's payment and an unpaid one's due date", () => {
		expect(
			dueOrPaid({
				status: "PAID",
				paidAt: at,
				dueDate: "2026-01-31T00:00:00.000Z",
			}),
		).toEqual({ prefix: "Paid", at });
		expect(dueOrPaid({ status: "OPEN", paidAt: null, dueDate: at })).toEqual({
			prefix: "Due",
			at,
		});
		expect(
			dueOrPaid({ status: "UNCOLLECTIBLE", paidAt: null, dueDate: at })?.prefix,
		).toBe("Due");
	});
	it("has nothing to say for a void invoice or a missing date", () => {
		expect(dueOrPaid({ status: "VOID", paidAt: null, dueDate: at })).toBeNull();
		expect(
			dueOrPaid({ status: "OPEN", paidAt: null, dueDate: null }),
		).toBeNull();
		expect(dueOrPaid({ status: "PAID", paidAt: null, dueDate: at })).toBeNull();
	});
});

describe("showsAmountDue", () => {
	it("hides the amount due once nothing can be collected", () => {
		expect(showsAmountDue("OPEN")).toBe(true);
		expect(showsAmountDue("PAID")).toBe(false);
		expect(showsAmountDue("VOID")).toBe(false);
	});
});
```

Put the import with the file's other imports.

- [ ] **Step 2: Run to see it fail**

Run: `bunx vitest run packages/studio/ui/tests/invoices-page.test.ts`
Expected: FAIL (module missing).

- [ ] **Step 3: Create `invoices/format.ts`**

```ts
import type {
	InvoiceStatus,
	InvoiceSummary,
} from "../../../../src/lanes/domain/contract";

/**
 * The one date worth a column: when a paid invoice was paid, or when an
 * unpaid one falls due. A void invoice has neither.
 */
export const dueOrPaid = (
	invoice: Pick<InvoiceSummary, "status" | "paidAt" | "dueDate">,
): { prefix: "Paid" | "Due"; at: string } | null => {
	if (invoice.status === "PAID") {
		return invoice.paidAt === null
			? null
			: { prefix: "Paid", at: invoice.paidAt };
	}
	if (invoice.status === "VOID" || invoice.dueDate === null) return null;
	return { prefix: "Due", at: invoice.dueDate };
};

/** A paid or void invoice has nothing left to collect. */
export const showsAmountDue = (status: InvoiceStatus): boolean =>
	status !== "PAID" && status !== "VOID";
```

- [ ] **Step 4: Search schema**

In `invoices/search.ts`:

- `limit: pageSizeField,`;
- delete `PAGE_SIZES`, the local `isPageSize` and the `.refine` at `:33`;
- point imports of `isPageSize` at `../../lib/cursor-pager` if anything still needs it.

In `invoices-page.test.ts`, the `limit: "25"` case (`:155-166`) now expects the healed size: 25 stays 25, and an off-menu value heals to 50. Delete a case only if it pinned the old 25 default.

- [ ] **Step 5: Columns**

```tsx
const invoiceColumns: ReadonlyArray<DomainColumn<InvoiceSummary>> = [
	{
		id: "number",
		header: "Number",
		kind: "id",
		priority: 1,
		cell: (invoice) => (
			<Link
				to="/invoices/$id"
				params={{ id: invoice.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
				translate="no"
			>
				{invoice.number}
			</Link>
		),
	},
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 1,
		cell: (invoice) => (
			<CustomerCell id={invoice.customerId} name={invoice.customerName} />
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (invoice) => (
			<InvoiceStatusBadge status={invoice.status} dueDate={invoice.dueDate} />
		),
	},
	{
		id: "total",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (invoice) => formatMoney(invoice.total, invoice.currency),
	},
	{
		id: "amountDue",
		header: "Amount due",
		kind: "money",
		priority: 3,
		cell: (invoice) =>
			showsAmountDue(invoice.status) ? (
				formatMoney(invoice.amountDue, invoice.currency)
			) : (
				<span className="domain-cell--muted">—</span>
			),
	},
	{
		id: "duePaid",
		header: "Due / Paid",
		kind: "date",
		priority: 2,
		cell: (invoice) => {
			const when = dueOrPaid(invoice);
			return when === null ? (
				<span className="domain-cell--muted">—</span>
			) : (
				<TimeCell iso={when.at} format="date" prefix={when.prefix} />
			);
		},
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (invoice) => <TimeCell iso={invoice.createdAt} />,
	},
];
```

- [ ] **Step 6: Page**

On the contract:

- **Filters**, in this order:
  - status `{ kind: "value", label: "status", value: INVOICE_STATUSES[search.status].label }`;
  - number `{ kind: "term", label: "number", value: search.number }`;
  - customer `{ kind: "value", label: "customer", value: useCustomerLabel(search.customer) }`, when set.

  Every set filter is listed. This fixes `/invoices?status=VOID&number=ZZZQQQ` naming only the number (`invoices/list.tsx:131`).

- **Status Select:** `aria-label={STATUS_FILTER_LABEL}`.
- **Primary:** "Create invoice", keeping its `focusableWhenDisabled`.
- **Pager:** `noun="Invoices"`.

- [ ] **Step 7: Detail header**

In `invoices/detail.tsx:549-556`:

- the `<h1>` holding the number becomes `<h1 className="domain-detail__amount" tabIndex={-1}>{formatMoney(invoice.total, invoice.currency)}</h1>`;
- the meta row holds the number (`<span translate="no">{invoice.number}</span>`), `<InvoiceStatusBadge status={invoice.status} dueDate={invoice.dueDate} />`, and one stamp:
  - `Due {formatListDate(invoice.dueDate)}` when `dueOrPaid(invoice)?.prefix === "Due"`;
  - otherwise `` `${formatMoney(invoice.amountDue, invoice.currency)} due` `` when `showsAmountDue(invoice.status)` and `amountDue > 0`;
  - else nothing.
- Keep the existing `IdChip` and actions.

- [ ] **Step 8: Run the tests**

Run: `bunx vitest run packages/studio/ui/tests/invoices-page.test.ts packages/studio/ui/tests/invoice-actions.test.ts packages/studio/ui/tests/invoice-status.test.ts`
Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add packages/studio/ui/src/routes/invoices packages/studio/ui/tests/invoices-page.test.ts
git commit -m "fix(studio): stop showing an amount due on paid and void invoices" -m "Void invoices showed their full total as due and paid ones still showed a due date. The list now shows when an invoice was paid, and the detail leads with the amount instead of the number."
```

---

### Task 10: Products and prices (spec §3.7, §3.8, §4.1)

**Files:**

- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/products/detail.tsx`:
  - add the helpers after `formatBilling` (`:113-128`);
  - the prices table (`:206-271`, columns `:709-724`) gets `stickyLastColumn` and `density="compact"`.
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/products/search.ts`, `list.tsx`; `routes/prices/search.ts`, `list.tsx`
- Test: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/tests/products-page.test.ts`, `prices-page.test.ts`

**Interfaces:**

- Consumes: `ProductListRow` (Task 4); `Table` `stickyLastColumn` (Task 1).
- Produces:

  ```ts
  formatPriceMoney(price: PriceSummary): string
  productBillingLabel(price: PriceSummary): string
  ```

  `formatPriceAmount` is unchanged; pickers, the discount detail and the meter detail keep using it.

- [ ] **Step 1: Write the failing tests**

Append to `ui/tests/products-page.test.ts`, adding the imports from `../src/routes/products/detail`:

```ts
const base = {
	id: "price_x",
	productId: "prod_x",
	unitAmount: 100,
	currency: "KES",
	type: "RECURRING" as const,
	model: "PER_UNIT" as const,
	billingInterval: "MONTH" as const,
	billingIntervalCount: 1,
	active: true,
	archivedAt: null,
	isDefault: true,
	createdAt: "2026-01-01T00:00:00.000Z",
};

describe("formatPriceMoney", () => {
	it("is money alone, so the column aligns, and names the tiered models", () => {
		expect(formatPriceMoney(base)).toBe("KES 1.00");
		expect(
			formatPriceMoney({ ...base, model: "TIERED", unitAmount: null }),
		).toBe("Graduated");
		expect(
			formatPriceMoney({ ...base, model: "VOLUME", unitAmount: null }),
		).toBe("Volume");
		expect(formatPriceMoney({ ...base, model: "FLAT", unitAmount: null })).toBe(
			"—",
		);
	});
});

describe("productBillingLabel", () => {
	it("puts the model before the cadence, and leaves Standard implicit", () => {
		expect(productBillingLabel(base)).toBe("Per unit · Every month");
		expect(productBillingLabel({ ...base, model: "FLAT" })).toBe("Every month");
		expect(
			productBillingLabel({
				...base,
				model: "FLAT",
				type: "ONE_TIME",
				billingInterval: null,
			}),
		).toBe("One-time");
	});
});
```

- [ ] **Step 2: Run to see it fail**

Run: `bunx vitest run packages/studio/ui/tests/products-page.test.ts`
Expected: FAIL (exports missing).

- [ ] **Step 3: Implement**

In `products/detail.tsx`, after `formatBilling`:

```ts
/**
 * A price's amount as a column shows it: money only, so amounts align on
 * their trailing edge. A tiered price has no unit amount and is named by its
 * model, in the same word the Model column uses.
 */
export const formatPriceMoney = (price: PriceSummary): string => {
	if (price.model === "TIERED" || price.model === "VOLUME")
		return PRICING_MODEL_LABELS[price.model];
	return price.unitAmount === null
		? "—"
		: formatMoney(price.unitAmount, price.currency);
};

/** The product list's Billing cell: "Per unit · Every month"; Standard goes unsaid. */
export const productBillingLabel = (price: PriceSummary): string =>
	price.model === "FLAT"
		? formatBilling(price)
		: `${PRICING_MODEL_LABELS[price.model]} · ${formatBilling(price)}`;
```

In the product detail's prices table:

- the `<Table>` gets `density="compact" stickyLastColumn`;
- its amount cells get `className="domain-cell--amount"` and render `formatPriceMoney(price)`;
- its Created cells render `<TimeCell iso={price.createdAt} />`.

- [ ] **Step 4: Search schemas**

Both `products/search.ts` and `prices/search.ts`:

- `limit: pageSizeField`;
- delete `PAGE_SIZES`.

In `prices/list.tsx`, `STATUS_ITEMS.all` (`:76`) becomes `ALL_STATUSES_LABEL`.

- [ ] **Step 5: Products columns and page**

```tsx
const PRODUCT_COLUMNS: ReadonlyArray<DomainColumn<ProductListRow>> = [
	{
		id: "name",
		header: "Name",
		kind: "text",
		priority: 1,
		className: "domain-rows__name",
		title: (product) => product.description ?? product.name,
		cell: (product) => (
			<Link
				to="/products/$id"
				params={{ id: product.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
			>
				{product.name}
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (product) => (
			<StatusBadge tone={product.active ? "positive" : "neutral"}>
				{product.active ? "Active" : "Archived"}
			</StatusBadge>
		),
	},
	{
		id: "price",
		header: "Price",
		kind: "money",
		priority: 1,
		cell: (product) =>
			product.defaultPrice === null
				? "—"
				: formatPriceMoney(product.defaultPrice),
	},
	{
		id: "billing",
		header: "Billing",
		kind: "text",
		priority: 2,
		className: "domain-cell--muted",
		cell: (product) =>
			product.defaultPrice === null
				? "—"
				: productBillingLabel(product.defaultPrice),
	},
	{
		id: "type",
		header: "Type",
		kind: "text",
		priority: 3,
		cell: (product) =>
			product.type === null
				? "—"
				: product.type === "service"
					? "Service"
					: "Good",
	},
	{
		id: "prices",
		header: "Prices",
		kind: "count",
		priority: 3,
		cell: (product) => COUNT.format(product.priceCount),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (product) => <TimeCell iso={product.createdAt} />,
	},
];
```

`COUNT` is `new Intl.NumberFormat("en-US")`.

Page on the contract:

- **Filters:** status `{ kind: "value", label: "status", value: search.status === "active" ? "Active" : "Archived" }` when not "all"; search term `{ kind: "term", label: "name", value: committed }`.
- **Heading:** the count badge stays.
- **Primary:** "Create product".
- **Pager:** `noun="Products"`, `total` as today.

- [ ] **Step 6: Prices columns and page**

```tsx
const PRICE_COLUMNS: ReadonlyArray<DomainColumn<PriceListRow>> = [
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (price) => (
			<Link
				to="/prices/$id"
				params={{ id: price.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
			>
				{formatPriceMoney(price)}
			</Link>
		),
	},
	{
		id: "product",
		header: "Product",
		kind: "text",
		priority: 1,
		title: (price) => price.productName ?? undefined,
		cell: (price) =>
			price.productName === null ? (
				<span className="domain-cell--muted">Deleted product</span>
			) : (
				<Link
					to="/products/$id"
					params={{ id: price.productId }}
					className="domain-row-link"
				>
					<span className="domain-cell__clip">{price.productName}</span>
				</Link>
			),
	},
	{
		id: "billing",
		header: "Billing",
		kind: "text",
		priority: 2,
		cell: (price) => formatBilling(price),
	},
	{
		id: "model",
		header: "Model",
		kind: "text",
		priority: 3,
		className: "domain-cell--muted",
		cell: (price) => PRICING_MODEL_LABELS[price.model],
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (price) => {
			const status = priceStatus(price);
			return (
				<StatusCell>
					<StatusBadge tone={statusTone(status)}>{status}</StatusBadge>
					{price.isDefault ? (
						<StatusBadge tone="neutral">Default</StatusBadge>
					) : null}
				</StatusCell>
			);
		},
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (price) => <TimeCell iso={price.createdAt} />,
	},
	{
		id: "id",
		header: "ID",
		kind: "id",
		priority: 3,
		className: "domain-cell--muted",
		title: (price) => price.id,
		cell: (price) => <span translate="no">{shortId(price.id)}</span>,
	},
];
```

Page on the contract, with filters for:

- product (`useCustomerLabel` does not apply: use the product picker's name, read from the first row's `productName`, or the product's `shortId` when there are no rows);
- status (`STATUS_ITEMS[search.status]`);
- billing and model (their existing item labels).

Then `noun="Prices"`. The prices list has no primary action.

- [ ] **Step 7: Run the tests**

Run: `bunx vitest run packages/studio/ui/tests/products-page.test.ts packages/studio/ui/tests/prices-page.test.ts packages/studio/ui/tests/product-write-form.test.ts packages/studio/ui/tests/price-form.test.ts`
Expected: PASS. A `prices-page.test.ts` case pinning the "Default" column or `formatPriceAmount` in the list is deleted.

- [ ] **Step 8: Commit**

```bash
git add packages/studio/ui/src/routes/products packages/studio/ui/src/routes/prices packages/studio/ui/tests/products-page.test.ts packages/studio/ui/tests/prices-page.test.ts
git commit -m "fix(studio): right-align price amounts and fold Default into status" -m "Price amounts were left-aligned with unit words inside the number, and an 89px Default column pushed Status and Created off screen at 1024. The product detail's price actions now stay pinned instead of clipping."
```

---

### Task 11: Discounts list (spec §3.9)

**Files:**

- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/discounts/detail.tsx:91` (export `redemptionsLabel`; add `discountExpiry`)
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/discounts/search.ts`, `list.tsx`
- Test: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/tests/discounts-page.test.ts`

**Interfaces:**

- Produces:

  ```ts
  redemptionsLabel(discount: Pick<DiscountSummary, "timesRedeemed" | "maxUses">): string  // now exported
  discountExpiry(discount: Pick<DiscountSummary, "state" | "startsAt" | "expiresAt">): { kind: "starts" | "expires"; at: string } | null
  ```

- [ ] **Step 1: Write the failing test**

Append to `ui/tests/discounts-page.test.ts`:

```ts
import {
	discountExpiry,
	redemptionsLabel,
} from "../src/routes/discounts/detail";

describe("discountExpiry", () => {
	it("says when a scheduled code starts, otherwise when it expires", () => {
		expect(
			discountExpiry({
				state: "scheduled",
				startsAt: "2026-11-01T00:00:00.000Z",
				expiresAt: null,
			}),
		).toEqual({
			kind: "starts",
			at: "2026-11-01T00:00:00.000Z",
		});
		expect(
			discountExpiry({
				state: "valid",
				startsAt: null,
				expiresAt: "2026-12-31T00:00:00.000Z",
			}),
		).toEqual({
			kind: "expires",
			at: "2026-12-31T00:00:00.000Z",
		});
		expect(
			discountExpiry({ state: "valid", startsAt: null, expiresAt: null }),
		).toBeNull();
	});
});

describe("redemptionsLabel", () => {
	it("shows the cap when there is one", () => {
		expect(redemptionsLabel({ timesRedeemed: 4, maxUses: 100 })).toBe(
			"4 / 100",
		);
		expect(redemptionsLabel({ timesRedeemed: 4, maxUses: null })).toBe("4");
	});
});
```

- [ ] **Step 2: Run to see it fail**

Run: `bunx vitest run packages/studio/ui/tests/discounts-page.test.ts`
Expected: FAIL (exports missing).

- [ ] **Step 3: Implement**

In `discounts/detail.tsx`, change `const redemptionsLabel` (`:91`) to `export const redemptionsLabel`, and add:

```ts
/** The date that decides whether a code works: its start while scheduled, else its expiry. */
export const discountExpiry = (
	discount: Pick<DiscountSummary, "state" | "startsAt" | "expiresAt">,
): { kind: "starts" | "expires"; at: string } | null => {
	if (discount.state === "scheduled" && discount.startsAt !== null) {
		return { kind: "starts", at: discount.startsAt };
	}
	return discount.expiresAt === null
		? null
		: { kind: "expires", at: discount.expiresAt };
};
```

- [ ] **Step 4: Search, columns and page**

In `discounts/search.ts`, set `limit: pageSizeField` and delete `PAGE_SIZES`. In `discounts/list.tsx`:

- `ACTIVE_ITEMS.all` (`:69`) becomes `ALL_STATUSES_LABEL`;
- the filter's `aria-label` (`:170`) becomes `STATUS_FILTER_LABEL`;
- replace `HEADERS` with:

```tsx
const DISCOUNT_COLUMNS: ReadonlyArray<DomainColumn<DiscountSummary>> = [
	{
		id: "code",
		header: "Code",
		kind: "id",
		priority: 1,
		cell: (discount) => (
			<Link
				to="/discounts/$id"
				params={{ id: discount.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
				translate="no"
			>
				{discount.code}
			</Link>
		),
	},
	{
		id: "value",
		header: "Value",
		kind: "money",
		priority: 1,
		cell: (discount) => discountValueLabel(discount),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (discount) => <DiscountStateBadge state={discount.state} />,
	},
	{
		id: "redemptions",
		header: "Redemptions",
		kind: "count",
		priority: 2,
		cell: (discount) => redemptionsLabel(discount),
	},
	{
		id: "duration",
		header: "Duration",
		kind: "text",
		priority: 3,
		className: "domain-cell--muted",
		cell: (discount) => durationLabel(discount),
	},
	{
		id: "expires",
		header: "Expires",
		kind: "date",
		priority: 2,
		cell: (discount) => {
			const when = discountExpiry(discount);
			if (when === null)
				return <span className="domain-cell--muted">Never</span>;
			return when.kind === "starts" ? (
				<TimeCell iso={when.at} format="date" prefix="Starts" />
			) : (
				<TimeCell iso={when.at} format="date" />
			);
		},
	},
	{
		id: "name",
		header: "Name",
		kind: "text",
		priority: 3,
		title: (discount) => discount.name ?? undefined,
		cell: (discount) => (
			<span className="domain-cell__clip">{orDash(discount.name)}</span>
		),
	},
];
```

Page on the contract:

- **Filters:** status `{ kind: "value", label: "status", value: ACTIVE_ITEMS[search.active] }` when not "all"; code term `{ kind: "term", label: "code", value: committed }`.
- **Primary:** "Create discount".
- **Pager:** `noun="Discounts"`.

- [ ] **Step 5: Run the tests**

Run: `bunx vitest run packages/studio/ui/tests/discounts-page.test.ts packages/studio/ui/tests/discount-write-form.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/studio/ui/src/routes/discounts packages/studio/ui/tests/discounts-page.test.ts
git commit -m "feat(studio): show when each discount code expires" -m "The list hid the dates that explain Expired and Scheduled while spending two columns on Used and Limit. The column now reads Status, as on every other list."
```

---

### Task 12: Meters list (spec §3.10)

**Files:**

- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/meters/search.ts`, `list.tsx`
- Test: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/tests/meters-search.test.ts`; Create `meters-page.test.ts`

**Interfaces:**

- Produces: `meterAggregation(meter: Pick<MeterSummary, "aggregation" | "aggregationProperty">): { label: string; property: string | null }`, exported from `meters/list.tsx`.

- [ ] **Step 1: Write the failing test**

`ui/tests/meters-page.test.ts`:

```ts
import { describe, expect, it } from "vitest";

import { meterAggregation } from "../src/routes/meters/list";

describe("meterAggregation", () => {
	it("reads Count bare and every other aggregation with its property", () => {
		expect(
			meterAggregation({ aggregation: "COUNT", aggregationProperty: null }),
		).toEqual({ label: "Count", property: null });
		expect(
			meterAggregation({ aggregation: "SUM", aggregationProperty: "quantity" }),
		).toEqual({
			label: "Sum of",
			property: "quantity",
		});
	});
});
```

- [ ] **Step 2: Run to see it fail**

Run: `bunx vitest run packages/studio/ui/tests/meters-page.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement, columns and page**

In `meters/list.tsx`:

```tsx
/** "Count", or "Sum of" plus the property, which the cell sets in mono. */
export const meterAggregation = (
	meter: Pick<MeterSummary, "aggregation" | "aggregationProperty">,
): { label: string; property: string | null } =>
	meter.aggregationProperty === null || meter.aggregation === "COUNT"
		? { label: aggregationLabel(meter.aggregation), property: null }
		: {
				label: `${aggregationLabel(meter.aggregation)} of`,
				property: meter.aggregationProperty,
			};

const METER_COLUMNS: ReadonlyArray<DomainColumn<MeterSummary>> = [
	{
		id: "name",
		header: "Name",
		kind: "text",
		priority: 1,
		className: "domain-rows__name",
		cell: (meter) => (
			<Link
				to="/meters/$id"
				params={{ id: meter.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
			>
				{meter.name}
			</Link>
		),
	},
	{
		id: "eventName",
		header: "Event name",
		kind: "id",
		priority: 1,
		cell: (meter) => <span translate="no">{meter.eventName}</span>,
	},
	{
		id: "aggregation",
		header: "Aggregation",
		kind: "text",
		priority: 2,
		cell: (meter) => {
			const { label, property } = meterAggregation(meter);
			return property === null ? (
				label
			) : (
				<>
					{label}{" "}
					<span className="domain-row-link__id" translate="no">
						{property}
					</span>
				</>
			);
		},
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (meter) => <MeterStatusBadge active={meter.active} />,
	},
	{
		id: "slug",
		header: "Slug",
		kind: "id",
		priority: 3,
		className: "domain-cell--muted",
		cell: (meter) => <span translate="no">{meter.slug}</span>,
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (meter) => <TimeCell iso={meter.createdAt} />,
	},
];
```

Search and page:

- `meters/search.ts`: set `limit: pageSizeField` and delete `PAGE_SIZES`.
- `FILTER_LABELS[ALL]` (`:62`) becomes `ALL_STATUSES_LABEL`, and the filter's `aria-label` (`:146`) becomes `STATUS_FILTER_LABEL`.
- **Heading:** `UsageHead view="meters"`, wrapped in `.domain-list__heading`.
- **Primary:** the create button. Its visible text and `aria-label` (`:184-192`) say "Create meter", and the read-only variant says "Create meter — unavailable, this connector is read-only".
- **Filters:**
  - status `{ kind: "value", label: "status", value: FILTER_LABELS[search.status] }` when filtered;
  - event name `{ kind: "term", label: "event name", value: search.event_name }` when set. This fixes "No meters count nope.event" (`meters/list.tsx:105`).
- **Pager:** `noun="Meters"`.

- [ ] **Step 4: Run the tests**

Run: `bunx vitest run packages/studio/ui/tests/meters-page.test.ts packages/studio/ui/tests/meters-search.test.ts packages/studio/ui/tests/meter-write-form.test.ts`
Expected: PASS. Delete any `meters-search.test.ts` case pinning an off-menu limit.

- [ ] **Step 5: Commit**

```bash
git add packages/studio/ui/src/routes/meters/list.tsx packages/studio/ui/src/routes/meters/search.ts packages/studio/ui/tests/meters-page.test.ts packages/studio/ui/tests/meters-search.test.ts
git commit -m "fix(studio): merge the meter property into its aggregation" -m "The Property column read a dash on every Count meter. The create button now says Create meter, like its own palette action and every other list."
```

---

### Task 13: Payment intents list and detail (spec §3.1, §4.1)

**Files:**

- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/payment-intents/format.ts` (add `mpesaFields`)
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/payment-intents/search.ts`, `list.tsx`, `detail.tsx:120-172`
- Test: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/tests/payment-intents-page.test.ts`

**Interfaces:**

- Consumes: `PaymentIntentSummary` with `customerName`, `phoneNumber`, `receiptNumber`, `failureMessage` (Task 4); `providerLabel` (Task 2).
- Produces:

  ```ts
  mpesaFields(providerMetadata: unknown): {
    receipt: string | null;
    checkoutRequestId: string | null;
    merchantRequestId: string | null;
    result: string | null;
  }
  ```

- [ ] **Step 1: Write the failing test**

Append to `ui/tests/payment-intents-page.test.ts`, adding `mpesaFields` to its import from `../src/routes/payment-intents/format`:

```ts
describe("mpesaFields", () => {
	it("reads the worker's keys from the callback-shaped metadata", () => {
		expect(
			mpesaFields({
				MerchantRequestID: "29115-34620561-1",
				CheckoutRequestID: "ws_CO_2600811",
				ResultCode: 0,
				ResultDesc: "The service request is processed successfully.",
				merchant_request_id: "29115-34620561-1",
				checkout_request_id: "ws_CO_2600811",
				provider_receipt_number: "Q2Z7NH",
			}),
		).toEqual({
			receipt: "Q2Z7NH",
			checkoutRequestId: "ws_CO_2600811",
			merchantRequestId: "29115-34620561-1",
			result: "The service request is processed successfully.",
		});
	});
	it("answers nulls for metadata that is absent or not an object", () => {
		const none = {
			receipt: null,
			checkoutRequestId: null,
			merchantRequestId: null,
			result: null,
		};
		expect(mpesaFields(null)).toEqual(none);
		expect(mpesaFields("x")).toEqual(none);
	});
});
```

- [ ] **Step 2: Run to see it fail**

Run: `bunx vitest run packages/studio/ui/tests/payment-intents-page.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `mpesaFields`**

```ts
const textAt = (value: unknown, key: string): string | null => {
	if (value === null || typeof value !== "object") return null;
	const field: unknown = Reflect.get(value, key);
	return typeof field === "string" && field.trim() !== "" ? field : null;
};

/**
 * The M-Pesa facts in an intent's `providerMetadata`, as the worker writes
 * them: its own snake_case keys, and Daraja's `ResultDesc` from the callback.
 */
export const mpesaFields = (
	providerMetadata: unknown,
): {
	receipt: string | null;
	checkoutRequestId: string | null;
	merchantRequestId: string | null;
	result: string | null;
} => ({
	receipt: textAt(providerMetadata, "provider_receipt_number"),
	checkoutRequestId: textAt(providerMetadata, "checkout_request_id"),
	merchantRequestId: textAt(providerMetadata, "merchant_request_id"),
	result: textAt(providerMetadata, "ResultDesc"),
});
```

- [ ] **Step 4: Search, columns and page**

In `payment-intents/search.ts`, set `limit: pageSizeField` and delete `PAGE_SIZES`. In the list:

```tsx
const INTENT_COLUMNS: ReadonlyArray<DomainColumn<PaymentIntentSummary>> = [
	{
		id: "id",
		header: "Payment intent",
		kind: "id",
		priority: 1,
		title: (intent) => intent.id,
		cell: (intent) => (
			<Link
				to="/payment-intents/$id"
				params={{ id: intent.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
				translate="no"
			>
				{shortId(intent.id)}
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (intent) => (
			<StatusBadge
				tone={statusTone(intent.status)}
				title={
					intent.status === "FAILED"
						? (intent.failureMessage ?? undefined)
						: undefined
				}
			>
				{PAYMENT_INTENT_STATUS_LABELS[intent.status]}
			</StatusBadge>
		),
	},
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 2,
		cell: (intent) => (
			<CustomerCell id={intent.customerId} name={intent.customerName} />
		),
	},
	{
		id: "phone",
		header: "Phone",
		kind: "text",
		priority: 3,
		cell: (intent) => <span translate="no">{orDash(intent.phoneNumber)}</span>,
	},
	{
		id: "description",
		header: "Description",
		kind: "text",
		priority: 3,
		title: (intent) => intent.description ?? undefined,
		cell: (intent) => (
			<span className="domain-cell__clip">{orDash(intent.description)}</span>
		),
	},
	{
		id: "receipt",
		header: "M-Pesa receipt",
		kind: "id",
		priority: 3,
		cell: (intent) => (
			<span translate="no">{orDash(intent.receiptNumber)}</span>
		),
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (intent) => formatMoney(intent.amount, intent.currency),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 1,
		cell: (intent) => <TimeCell iso={intent.createdAt} />,
	},
];
```

Page on the contract:

- **Customer chip** (`payment-intents/list.tsx:153-173`): shows `customer {useCustomerLabel(search.customer)}` instead of the raw id.
- **Filters:** status `{ kind: "value", label: "status", value: PAYMENT_INTENT_STATUS_LABELS[search.status] }`; customer `{ kind: "value", label: "customer", value: customerLabel }`.
- **Pager:** `noun="Payment intents"`.
- **Cleanup:** delete the `header === "Amount"` comparison (`:197`) and the Provider column.

- [ ] **Step 5: Detail M-Pesa group**

In `payment-intents/detail.tsx` (fields `:123-159`):

- **Provider field:** reads `providerLabel(intent.provider)`.
- **M-Pesa group:** after the existing field grid, add a subtitle `<h3 className="domain-card__subtitle">M-Pesa</h3>` and a field grid with Phone (`intent.phoneNumber`, `translate="no"`), Receipt, Checkout request ID, Merchant request ID and Result. The last four come from `mpesaFields(intent.providerMetadata)`; each uses the file's existing `Field` component and shows `—` when null.
- **Provider metadata:** below the group, render `intent.providerMetadata` with the same JSON block component the transaction detail uses for its provider metadata (`transactions/detail.tsx:168-170`), titled "Provider metadata".
- **Related tables:** the related transactions table renders `TRANSACTION_STATUS_LABELS` for status (`:273`) and `TRANSACTION_TYPE_LABELS` for type (`:281`); every related table gets `density="compact"`.

- [ ] **Step 6: Run the tests**

Run: `bunx vitest run packages/studio/ui/tests/payment-intents-page.test.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add packages/studio/ui/src/routes/payment-intents packages/studio/ui/tests/payment-intents-page.test.ts
git commit -m "feat(studio): show customer, phone and M-Pesa receipt on payment intents" -m "Support looks payments up by MSISDN and receipt, but the list showed a bare customer id and a Provider column that read DARAJA on every row. The detail never rendered the provider metadata at all."
```

---

### Task 14: Transactions list and detail (spec §3.2, §4.1)

**Files:**

- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/transactions/search.ts`, `list.tsx`, `detail.tsx:109-118`
- Test: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/tests/transactions-page.test.ts`

**Interfaces:**

- Consumes: `TransactionSummary.customerName`, `providerReference` (Task 4); the `TRANSACTION_*` labels (Task 2).
- Produces: `signedAmount(transaction: Pick<TransactionSummary, "type" | "amount" | "currency">): string`, exported from `transactions/list.tsx`.

- [ ] **Step 1: Write the failing test**

Append to `ui/tests/transactions-page.test.ts`:

```ts
import { signedAmount } from "../src/routes/transactions/list";

describe("signedAmount", () => {
	it("prints a refund with a minus sign, the way a statement does", () => {
		expect(
			signedAmount({ type: "REFUND", amount: 531_250, currency: "KES" }),
		).toBe("−KES 5,312.50");
		expect(
			signedAmount({ type: "PAYMENT", amount: 531_250, currency: "KES" }),
		).toBe("KES 5,312.50");
	});
});
```

- [ ] **Step 2: Run to see it fail**

Run: `bunx vitest run packages/studio/ui/tests/transactions-page.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement, columns and page**

```tsx
/** A refund reads as money leaving: U+2212, not a hyphen. */
export const signedAmount = (
	transaction: Pick<TransactionSummary, "type" | "amount" | "currency">,
): string => {
	const money = formatMoney(transaction.amount, transaction.currency);
	return transaction.type === "REFUND" ? `−${money}` : money;
};

const TRANSACTION_COLUMNS: ReadonlyArray<DomainColumn<TransactionSummary>> = [
	{
		id: "id",
		header: "Transaction",
		kind: "id",
		priority: 1,
		title: (txn) => txn.id,
		cell: (txn) => (
			<Link
				to="/transactions/$id"
				params={{ id: txn.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
				translate="no"
			>
				{shortId(txn.id)}
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (txn) => (
			<StatusBadge tone={statusTone(txn.status)}>
				{TRANSACTION_STATUS_LABELS[txn.status]}
			</StatusBadge>
		),
	},
	{
		id: "type",
		header: "Type",
		kind: "text",
		priority: 2,
		cell: (txn) => TRANSACTION_TYPE_LABELS[txn.type],
	},
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 2,
		cell: (txn) => <CustomerCell id={txn.customerId} name={txn.customerName} />,
	},
	{
		id: "reference",
		header: "Reference",
		kind: "id",
		priority: 3,
		title: (txn) =>
			`${txn.provider.toUpperCase() === "DARAJA" ? "M-Pesa receipt" : "Provider reference"} ${txn.providerReference}`,
		cell: (txn) => <span translate="no">{txn.providerReference}</span>,
	},
	{
		id: "paymentIntent",
		header: "Payment intent",
		kind: "id",
		priority: 3,
		cell: (txn) => (
			<Link
				to="/payment-intents/$id"
				params={{ id: txn.paymentIntentId }}
				className="domain-row-link"
				translate="no"
			>
				{shortId(txn.paymentIntentId)}
			</Link>
		),
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (txn) => signedAmount(txn),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 1,
		cell: (txn) => <TimeCell iso={txn.createdAt} />,
	},
];
```

Page on the contract:

- **Selects:** the type and status Select items (`transactions/list.tsx:61-73`, `:139-143`, `:169-173`) show `TRANSACTION_TYPE_LABELS[value]` and `TRANSACTION_STATUS_LABELS[value]`, with "All types" and `ALL_STATUSES_LABEL` first.
- **Filters:** type, status and customer by label and name (`useCustomerLabel`). This fixes "Filtered by type REFUND and status PENDING."
- **Customer chip:** shows the customer's name.
- **Pager:** `noun="Transactions"`.
- **Cleanup:** delete the `header === "Amount"` comparison (`:236`) and the Provider column.
- **Search:** in `transactions/search.ts`, set `limit: pageSizeField` and delete `PAGE_SIZES`.

- [ ] **Step 4: Detail header**

In `transactions/detail.tsx:109-118`:

- the Type badge becomes plain text `<span className="domain-detail__stamp">{TRANSACTION_TYPE_LABELS[transaction.type]}</span>`;
- the status badge becomes `<StatusBadge tone={statusTone(transaction.status)}>{TRANSACTION_STATUS_LABELS[transaction.status]}</StatusBadge>`;
- add a "Reference" field holding `transaction.providerReference`, mono with `translate="no"`, beside the existing Provider field;
- the Provider field reads `providerLabel(transaction.provider)`.

- [ ] **Step 5: Run the tests**

Run: `bunx vitest run packages/studio/ui/tests/transactions-page.test.ts`
Expected: PASS. Change any assertion of raw-enum filter items to the labels.

- [ ] **Step 6: Commit**

```bash
git add packages/studio/ui/src/routes/transactions packages/studio/ui/tests/transactions-page.test.ts
git commit -m "fix(studio): word transaction statuses and name their customers" -m "Transactions rendered raw COMPLETED, REFUND and DARAJA in cells, filters and empty states while every other list used sentence case. Refunds now read as negative amounts, and the M-Pesa reference is on the row."
```

---

### Task 15: Checkout sessions list and detail header (spec §3.3, §4.1, §4.5)

**Files:**

- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/checkout-sessions/search.ts`, `list.tsx`, `detail.tsx:392-406`
- Test: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/tests/checkout-sessions-page.test.ts`, `checkout-sessions-search.test.ts`

**Interfaces:**

- Produces: `expiresText(session: Pick<CheckoutSessionSummary, "status" | "pastExpiry" | "expiresAt">, now: Date): string | null`, exported from `checkout-sessions/list.tsx`.

- [ ] **Step 1: Write the failing test**

Append to `ui/tests/checkout-sessions-page.test.ts`:

```ts
import { expiresText } from "../src/routes/checkout-sessions/list";

describe("expiresText", () => {
	const now = new Date(2026, 6, 1, 12);
	const inDays = (days: number) =>
		new Date(2026, 6, 1 + days, 12).toISOString();
	it("counts down an open session and dates an expired one", () => {
		expect(
			expiresText(
				{ status: "OPEN", pastExpiry: false, expiresAt: inDays(3) },
				now,
			),
		).toBe("in 3 days");
		expect(
			expiresText(
				{ status: "OPEN", pastExpiry: true, expiresAt: inDays(-2) },
				now,
			),
		).toBe("Expired 2 days ago");
		expect(
			expiresText(
				{ status: "EXPIRED", pastExpiry: false, expiresAt: inDays(-2) },
				now,
			),
		).toBe("Expired 2 days ago");
	});
	it("has no expiry to show once completed", () => {
		expect(
			expiresText(
				{ status: "COMPLETE", pastExpiry: false, expiresAt: inDays(-2) },
				now,
			),
		).toBeNull();
	});
});
```

- [ ] **Step 2: Run to see it fail**

Run: `bunx vitest run packages/studio/ui/tests/checkout-sessions-page.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement, columns and page**

```tsx
/** "in 3 days" while open; "Expired 2 days ago" once past; nothing once completed. */
export const expiresText = (
	session: Pick<CheckoutSessionSummary, "status" | "pastExpiry" | "expiresAt">,
	now: Date,
): string | null => {
	if (session.status === "COMPLETE") return null;
	const relative = formatRelativeTime(session.expiresAt, now);
	return session.status === "EXPIRED" || session.pastExpiry
		? `Expired ${relative}`
		: relative;
};

const sessionColumns = (
	now: Date,
): ReadonlyArray<DomainColumn<CheckoutSessionSummary>> => [
	{
		id: "id",
		header: "Session",
		kind: "id",
		priority: 1,
		title: (session) => session.id,
		cell: (session) => (
			<Link
				to="/checkout-sessions/$id"
				params={{ id: session.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
				translate="no"
			>
				{shortId(session.id)}
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (session) => (
			<StatusCell>
				<CheckoutSessionStatusBadge status={session.status} />
				{session.pastExpiry ? (
					<StatusBadge tone="warning">Past expiry</StatusBadge>
				) : null}
			</StatusCell>
		),
	},
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 2,
		cell: (session) => (
			<CustomerCell
				id={session.customerId}
				name={session.customerName}
				email={session.customerEmail}
			/>
		),
	},
	{
		id: "mode",
		header: "Mode",
		kind: "text",
		priority: 3,
		cell: (session) => MODE_LABELS[session.mode],
	},
	{
		id: "paymentIntent",
		header: "Payment intent",
		kind: "id",
		priority: 3,
		cell: (session) =>
			session.paymentIntentId === null ? (
				<span className="domain-cell--muted">—</span>
			) : (
				<Link
					to="/payment-intents/$id"
					params={{ id: session.paymentIntentId }}
					className="domain-row-link"
					translate="no"
				>
					{shortId(session.paymentIntentId)}
				</Link>
			),
	},
	{
		id: "amount",
		header: "Amount",
		kind: "money",
		priority: 1,
		cell: (session) => formatSessionAmount(session),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		cell: (session) => <TimeCell iso={session.createdAt} />,
	},
	{
		id: "expires",
		header: "Expires",
		kind: "date",
		priority: 2,
		title: (session) => listTimeTitle(session.expiresAt),
		cell: (session) => {
			const text = expiresText(session, now);
			return text === null ? (
				<span className="domain-cell--muted">—</span>
			) : (
				text
			);
		},
	},
];
```

Page on the contract (`const columns = useMemo(() => sessionColumns(new Date()), [])`):

- **Primary:** the create button's text and `aria-label` say "Create session" (`:206`).
- **Filters:** status (`CHECKOUT_SESSION_STATUS_LABELS`) and customer (`useCustomerLabel`).
- **Pager:** `noun="Checkout sessions"`.
- **Cleanup:** delete the hand-written customer cell (`:293-310`), the money-cell link (`:311-321`), and the Items and Past expiry columns.
- **Search:** in `checkout-sessions/search.ts`, set `limit: pageSizeField` and delete `PAGE_SIZES`.

- [ ] **Step 4: Detail header**

In `checkout-sessions/detail.tsx:392-406`:

- the `<h1>` holding the full id becomes `<h1 className="domain-detail__amount" tabIndex={-1}>{formatSessionAmount(session)}</h1>`;
- the row under it holds `<CheckoutSessionStatusBadge status={session.status} />` and the existing `IdChip`;
- the id appears only in the chip.

- [ ] **Step 5: Run the tests**

Run: `bunx vitest run packages/studio/ui/tests/checkout-sessions-page.test.ts packages/studio/ui/tests/checkout-sessions-search.test.ts packages/studio/ui/tests/checkout-write-form.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/studio/ui/src/routes/checkout-sessions packages/studio/ui/tests/checkout-sessions-page.test.ts packages/studio/ui/tests/checkout-sessions-search.test.ts
git commit -m "fix(studio): give checkout sessions an identity column and relative expiry" -m "The session's link sat on its amount, a Past expiry column spent 126px on dashes, and Items read 1 on most rows. The detail header showed the full id twice where payment intents lead with the amount."
```

---

### Task 16: Events list, detail and the live control (spec §3.11, §4.3)

**Files:**

- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/events/search.ts:65-72` (`objectRoute` replaces `paymentIntentIdOfObjectRef`)
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/events/list.tsx` (page, live card `:322-367`)
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/events/detail.tsx` (object `:162-166`, deliveries `:232-285`)
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/live-control.tsx:34`
- Test: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/tests/events-page.test.ts`

**Interfaces:**

- Consumes: `deliveryColumns("event")`, `DeliveryStatusBadge` (Task 3).
- Produces:

  ```ts
  type ObjectRoute = { to: ObjectRouteTo; id: string; objectType: string }
  objectRoute(objectType: string | null, objectId: string | null): ObjectRoute | null
  ```

  `ObjectRouteTo` is the union of the eleven `"/…/$id"` paths.

- [ ] **Step 1: Write the failing test**

In `ui/tests/events-page.test.ts`, replace the `paymentIntentIdOfObjectRef` cases with:

```ts
describe("objectRoute", () => {
	it("re-prefixes a stored object id and routes it to its page", () => {
		expect(
			objectRoute("customer", "40010000-0004-4000-8000-0000000f4244"),
		).toEqual({
			to: "/customers/$id",
			id: "cus_40010000-0004-4000-8000-0000000f4244",
			objectType: "customer",
		});
		expect(
			objectRoute("payment_intent", "40050000-0001-4000-8000-000004c4b401")?.to,
		).toBe("/payment-intents/$id");
		expect(
			objectRoute("webhook_endpoint", "40090000-0001-4000-8000-000008954401")
				?.to,
		).toBe("/webhooks/$id");
	});
	it("routes nothing it cannot name or validate", () => {
		expect(
			objectRoute("ledger_entry", "40010000-0004-4000-8000-0000000f4244"),
		).toBeNull();
		expect(objectRoute("customer", "not-a-uuid")).toBeNull();
		expect(objectRoute(null, null)).toBeNull();
	});
});
```

Update the file's import accordingly.

- [ ] **Step 2: Run to see it fail**

Run: `bunx vitest run packages/studio/ui/tests/events-page.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `objectRoute` in `events/search.ts`**

Replace `paymentIntentIdOfObjectRef` (`:65-72`) and update its importers (`events/list.tsx`, `events/detail.tsx`):

```ts
const OBJECT_ROUTES = {
	customer: { prefix: "cus_", to: "/customers/$id", schema: customerIdSchema },
	subscription: {
		prefix: "sub_",
		to: "/subscriptions/$id",
		schema: subscriptionIdSchema,
	},
	invoice: { prefix: "in_", to: "/invoices/$id", schema: invoiceIdSchema },
	product: { prefix: "prod_", to: "/products/$id", schema: productIdSchema },
	price: { prefix: "price_", to: "/prices/$id", schema: priceIdSchema },
	discount: { prefix: "di_", to: "/discounts/$id", schema: discountIdSchema },
	payment_intent: {
		prefix: "pi_",
		to: "/payment-intents/$id",
		schema: paymentIntentIdSchema,
	},
	transaction: {
		prefix: "txn_",
		to: "/transactions/$id",
		schema: transactionIdSchema,
	},
	checkout_session: {
		prefix: "cs_",
		to: "/checkout-sessions/$id",
		schema: checkoutSessionIdSchema,
	},
	webhook_endpoint: {
		prefix: "we_",
		to: "/webhooks/$id",
		schema: webhookEndpointIdSchema,
	},
	meter: { prefix: "mtr_", to: "/meters/$id", schema: meterIdSchema },
} as const;

export type ObjectRouteTo =
	(typeof OBJECT_ROUTES)[keyof typeof OBJECT_ROUTES]["to"];
export type ObjectRoute = { to: ObjectRouteTo; id: string; objectType: string };

/**
 * An event's object as a link: the stored bare uuid re-prefixed, then
 * validated with that resource's own id schema. A type with no page, or an id
 * that is not the resource's shape, gets no link.
 */
export const objectRoute = (
	objectType: string | null,
	objectId: string | null,
): ObjectRoute | null => {
	if (objectType === null || objectId === null) return null;
	const route = OBJECT_ROUTES[objectType as keyof typeof OBJECT_ROUTES];
	if (route === undefined) return null;
	const id = objectId.startsWith(route.prefix)
		? objectId
		: `${route.prefix}${objectId}`;
	return route.schema.safeParse(id).success
		? { to: route.to, id, objectType }
		: null;
};
```

Import the eleven `*IdSchema` from `../../../../src/lanes/domain/contract`. In TSX, render the link as `<Link to={ref.to} params={{ id: ref.id }} className="domain-row-link" title={ref.objectType} translate="no">{shortId(ref.id)}</Link>`. If TanStack's typing rejects the union `to`, switch on `ref.to` with one `<Link>` per literal inside a small `ObjectLink` component in `events/list.tsx`; `events/detail.tsx` imports it.

- [ ] **Step 4: Columns and page**

```tsx
const EVENT_COLUMNS: ReadonlyArray<DomainColumn<EventSummary>> = [
	{
		id: "type",
		header: "Event type",
		kind: "id",
		priority: 1,
		cell: (event) => (
			<Link
				to="/events/$id"
				params={{ id: event.id }}
				state={{ from: "list" }}
				className="domain-rows__link domain-cell__lead"
				translate="no"
			>
				{event.type}
			</Link>
		),
	},
	{
		id: "object",
		header: "Object",
		kind: "id",
		priority: 2,
		cell: (event) => (
			<ObjectLink objectType={event.objectType} objectId={event.objectId} />
		),
	},
	{
		id: "delivery",
		header: "Delivery",
		kind: "status",
		priority: 1,
		cell: (event) =>
			event.lastDeliveryStatus === null ? (
				<span className="domain-cell--muted">—</span>
			) : (
				<DeliveryStatusBadge status={event.lastDeliveryStatus} />
			),
	},
	{
		id: "failed",
		header: "Failed attempts",
		kind: "count",
		priority: 2,
		cell: (event) =>
			event.failedDeliveries > 0 ? (
				<StatusBadge tone="negative">
					{COUNT.format(event.failedDeliveries)}
				</StatusBadge>
			) : (
				<span className="domain-cell--muted">0</span>
			),
	},
	{
		id: "id",
		header: "ID",
		kind: "id",
		priority: 3,
		className: "domain-cell--muted",
		title: (event) => event.id,
		cell: (event) => <span translate="no">{shortId(event.id)}</span>,
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 1,
		cell: (event) => <TimeCell iso={event.createdAt} />,
	},
];
```

`ObjectLink` renders:

- the link from `objectRoute`;
- otherwise, for a non-null id, a muted `shortId(objectId)` with `title={objectType ?? undefined}`;
- otherwise "—".

Page on the contract:

- **Tools:** the type filter group (unchanged), then `<LiveControl live={live} state={tail.state} subject="events" onToggle={() => setLive((on) => !on)} />`, then Refresh.
- **Live Card:** delete the whole `<Card className="domain-card">…</Card>` (`:322-367`) and `frameTime` if unused. In its place, when `tail.events.length > 0`, render:

```tsx
<div className="domain-live-banner" role="status">
	<span>
		{tail.events.length === 1
			? "1 new event"
			: `${COUNT.format(tail.events.length)} new events`}
	</span>
	<Button variant="outline" size="sm" onClick={refreshList}>
		Show new events
	</Button>
	<Button variant="ghost" size="sm" onClick={tail.clear}>
		Clear
	</Button>
</div>
```

- **Filters:** the type term `{ kind: "term", label: "type", value: committed }` and the object filter `{ kind: "value", label: "object", value: objectFilterLabel }`.
- **Pager:** `noun="Events"`.
- **Cleanup:** delete the `header === "Succeeded" || header === "Failed"` comparison (`:396`).

- [ ] **Step 5: Detail**

In `events/detail.tsx`:

- **Object field** (`:162-166`): renders `<ObjectLink …/>`.
- **Last delivery status badge** (`:202-206`): becomes `<DeliveryStatusBadge status={event.lastDeliveryStatus} />` when non-null.
- **Deliveries table** (`:232-285`) is replaced by:

```tsx
<DomainListTable
	label="Deliveries"
	columns={deliveryColumns("event")}
	rows={detail.deliveries}
	pending={false}
	fetching={false}
	limit={detail.deliveries.length}
	empty={
		<DomainEmpty
			title="No deliveries yet"
			body="Deliveries appear here once an endpoint is sent this event."
		/>
	}
/>
```

`detail.deliveries` is the property the detail reads today. Keep the card's heading and count badge.

- [ ] **Step 6: Live control height**

In `live-control.tsx:34`, `<Button variant="outline" size="sm" onClick={onToggle}>` becomes `<Button variant="outline" onClick={onToggle}>`.

- [ ] **Step 7: Run the tests**

Run: `bunx vitest run packages/studio/ui/tests/events-page.test.ts packages/studio/ui/tests/logs-page.test.ts`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add packages/studio/ui/src/routes/events packages/studio/ui/src/routes/live-control.tsx packages/studio/ui/tests/events-page.test.ts
git commit -m "feat(studio): lead events with their type and link every object" -m "The list led with an opaque id, repeated the type's prefix in an Object type column, and linked only payment intents. The live tail's card took 118px even when paused; it is now a toolbar control plus a banner that appears only when events are waiting."
```

---

### Task 17: Usage events list (spec §3.12)

**Files:**

- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/usage-events/search.ts`, `list.tsx`
- Test: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/tests/usage-events-search.test.ts`; Create `usage-events-page.test.ts`

**Interfaces:**

- Produces: `splitQuantity(properties: Record<string, string | number>): { quantity: number | null; rest: string }`, exported from `usage-events/list.tsx`.

- [ ] **Step 1: Write the failing test**

`ui/tests/usage-events-page.test.ts`:

```ts
import { describe, expect, it } from "vitest";

import { splitQuantity } from "../src/routes/usage-events/list";

describe("splitQuantity", () => {
	it("lifts quantity out of the properties and lists the rest", () => {
		expect(
			splitQuantity({ route: "/v1/payment_intents", quantity: 3 }),
		).toEqual({
			quantity: 3,
			rest: "route=/v1/payment_intents",
		});
		expect(splitQuantity({ quantity: "12" })).toEqual({
			quantity: 12,
			rest: "",
		});
	});
	it("has no quantity when it is absent or not a number", () => {
		expect(splitQuantity({ route: "/v1" })).toEqual({
			quantity: null,
			rest: "route=/v1",
		});
		expect(splitQuantity({ quantity: "many" }).quantity).toBeNull();
	});
});
```

- [ ] **Step 2: Run to see it fail**

Run: `bunx vitest run packages/studio/ui/tests/usage-events-page.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement, columns and page**

```tsx
/** The metered number a reader scans for, apart from the other properties. */
export const splitQuantity = (
	properties: Record<string, string | number>,
): { quantity: number | null; rest: string } => {
	const { quantity: raw, ...others } = properties;
	const parsed =
		typeof raw === "number"
			? raw
			: typeof raw === "string"
				? Number(raw)
				: Number.NaN;
	return {
		quantity:
			raw !== undefined && raw !== "" && Number.isFinite(parsed)
				? parsed
				: null,
		rest: Object.entries(others)
			.map(([key, value]) => `${key}=${String(value)}`)
			.join(", "),
	};
};

const USAGE_COLUMNS: ReadonlyArray<DomainColumn<UsageEventSummary>> = [
	{
		id: "customer",
		header: "Customer",
		kind: "text",
		priority: 1,
		title: (event) =>
			[event.customerName, event.externalCustomerId]
				.filter((part) => part !== null)
				.join(" · "),
		cell: (event) => (
			<>
				{event.customerId === null ? (
					<span translate="no">{event.externalCustomerId}</span>
				) : (
					<Link
						to="/customers/$id"
						params={{ id: event.customerId }}
						className="domain-rows__link"
					>
						{event.customerName ?? shortId(event.customerId)}
					</Link>
				)}
				{event.customerId === null ? null : (
					<span className="domain-note domain-cell--mono" translate="no">
						{event.externalCustomerId}
					</span>
				)}
			</>
		),
	},
	{
		id: "eventName",
		header: "Event name",
		kind: "id",
		priority: 2,
		cell: (event) => <span translate="no">{event.eventName}</span>,
	},
	{
		id: "quantity",
		header: "Quantity",
		kind: "count",
		priority: 1,
		cell: (event) => {
			const { quantity } = splitQuantity(event.properties);
			return quantity === null ? (
				<span className="domain-cell--muted">—</span>
			) : (
				COUNT.format(quantity)
			);
		},
	},
	{
		id: "properties",
		header: "Properties",
		kind: "text",
		priority: 3,
		title: (event) => splitQuantity(event.properties).rest || undefined,
		cell: (event) => (
			<span className="domain-cell__clip" translate="no">
				{orDash(splitQuantity(event.properties).rest)}
			</span>
		),
	},
	{
		id: "timestamp",
		header: "Timestamp",
		kind: "datetime",
		priority: 1,
		cell: (event) => <TimeCell iso={event.timestamp} />,
	},
	{
		id: "id",
		header: "ID",
		kind: "id",
		priority: 3,
		className: "domain-cell--muted",
		title: (event) => event.id,
		cell: (event) => <span translate="no">{shortId(event.id)}</span>,
	},
];
```

Page on the contract:

- **Heading:** `UsageHead view="events"` inside `.domain-list__heading`.
- **Tools:** the customer filter, event name, From, To and Refresh.
- **Primary:** "Record usage event", unchanged wording.
- **Filters:** customer (`useCustomerLabel`), event name (term), from and to (values `formatListDate(…)` of the committed dates).
- **Pager:** `noun="Usage events"`.
- **Search:** in `usage-events/search.ts`, set `limit: pageSizeField` and delete `PAGE_SIZES`. Delete any `usage-events-search.test.ts` case pinning an off-menu limit.

- [ ] **Step 4: Run the tests**

Run: `bunx vitest run packages/studio/ui/tests/usage-events-page.test.ts packages/studio/ui/tests/usage-events-search.test.ts packages/studio/ui/tests/usage-event-write-form.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/studio/ui/src/routes/usage-events packages/studio/ui/tests/usage-events-page.test.ts packages/studio/ui/tests/usage-events-search.test.ts
git commit -m "feat(studio): give usage events a quantity column" -m "The metered number sat at the end of a properties string clipped at 240px, and the row led with an id that has no page. The customer now leads and its external id rides along in the same cell."
```

---

### Task 18: Webhook endpoints, the Deliveries list and delivery labels (spec §3.13, §3.14, §4.1)

**Files:**

- Create: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/webhooks/deliveries.tsx`
- Delete: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/webhooks/queue.tsx`
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/webhooks/search.ts:32-67`, `list.tsx` (endpoints view and tabs `:330-374`), `detail.tsx:57-64,206,261-293`
- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/webhook-deliveries/detail.tsx:210-214` and its trigger field
- Test: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/tests/webhooks-page.test.ts`

**Interfaces:**

- Consumes: `WebhookEndpointListRow` and `DeliveryListQueryInput.createdAfter` (Task 4); `deliveryColumns`, `DeliveryStatusBadge` (Task 3); `DELIVERY_STATUS_LABELS`, `DELIVERY_TRIGGER_LABELS` (Task 2).
- Produces:

  ```ts
  webhooksSearchSchema.view: "endpoints" | "deliveries"  // "queue" heals to "deliveries"
  WebhooksSearch += { status?: DeliveryStatus; endpoint?: string; window?: "24h" }
  deliveriesQueryFromSearch(search: WebhooksSearch, now: Date): DeliveryListQueryInput
  listeningLabel(count: number): string
  hostOf  // kept; delivery-columns imports it
  ```

- [ ] **Step 1: Write the failing tests**

In `ui/tests/webhooks-page.test.ts`, delete the `cutToWindow` describe and its import, then add, importing `deliveriesQueryFromSearch`, `listeningLabel` and `webhooksSearchSchema` from `../src/routes/webhooks/search`:

```ts
describe("webhooksSearchSchema views", () => {
	it("heals the retired queue view to deliveries and unknown values to endpoints", () => {
		expect(webhooksSearchSchema.parse({ view: "queue" }).view).toBe(
			"deliveries",
		);
		expect(webhooksSearchSchema.parse({ view: "nope" }).view).toBe("endpoints");
	});
	it("drops a status or endpoint it cannot read", () => {
		const search = webhooksSearchSchema.parse({
			view: "deliveries",
			status: "LOST",
			endpoint: "x",
		});
		expect(search.status).toBeUndefined();
		expect(search.endpoint).toBeUndefined();
	});
});

describe("deliveriesQueryFromSearch", () => {
	const now = new Date("2026-10-01T12:34:56.789Z");
	it("windows the last 24 hours from the start of the current minute", () => {
		const query = deliveriesQueryFromSearch(
			webhooksSearchSchema.parse({
				view: "deliveries",
				window: "24h",
				status: "RETRYING",
			}),
			now,
		);
		expect(query.createdAfter).toBe("2026-09-30T12:34:00.000Z");
		expect(query.status).toBe("RETRYING");
	});
	it("sends no window by default", () => {
		expect(
			deliveriesQueryFromSearch(
				webhooksSearchSchema.parse({ view: "deliveries" }),
				now,
			).createdAfter,
		).toBeUndefined();
	});
});

describe("listeningLabel", () => {
	it("reads an empty list as every event", () => {
		expect(listeningLabel(0)).toBe("All events");
		expect(listeningLabel(1)).toBe("1 event");
		expect(listeningLabel(3)).toBe("3 events");
	});
});
```

- [ ] **Step 2: Run to see them fail**

Run: `bunx vitest run packages/studio/ui/tests/webhooks-page.test.ts`
Expected: FAIL.

- [ ] **Step 3: Search schema**

Replace `webhooksSearchSchema` (`webhooks/search.ts:32-47`) and add the helpers. `PAGE_SIZES` (`:19`) is deleted.

```ts
export const webhooksSearchSchema = z.object({
	limit: pageSizeField,
	...cursorSearchFields,
	/** Enabled/disabled filter on the endpoints view. */
	active: z.preprocess(toActive, z.boolean().optional()).catch(undefined),
	/** Which view is on screen. The retired `queue` view became `deliveries`. */
	view: z
		.preprocess(
			(value) => (value === "queue" ? "deliveries" : value),
			z.enum(["endpoints", "deliveries"]),
		)
		.catch("endpoints"),
	/** Deliveries view: one delivery status. */
	status: deliveryStatusSchema.optional().catch(undefined),
	/** Deliveries view: one endpoint. */
	endpoint: webhookEndpointIdSchema.optional().catch(undefined),
	/** Deliveries view: "24h" keeps the last 24 hours. */
	window: z.enum(["24h"]).optional().catch(undefined),
});

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The deliveries view's lane query. The window starts at the top of the
 * current minute, so the query (and its cache key) holds still for a minute
 * instead of changing on every render.
 */
export const deliveriesQueryFromSearch = (
	search: WebhooksSearch,
	now: Date,
): DeliveryListQueryInput => {
	const query: DeliveryListQueryInput = {
		limit: search.limit,
		startingAfter: search.starting_after,
		endingBefore: search.ending_before,
	};
	if (search.status !== undefined) query.status = search.status;
	if (search.endpoint !== undefined) query.endpointId = search.endpoint;
	if (search.window === "24h") {
		const minute = Math.floor(now.getTime() / 60_000) * 60_000;
		query.createdAfter = new Date(minute - DAY_MS).toISOString();
	}
	return query;
};

/** An endpoint with no event list listens to every event. */
export const listeningLabel = (count: number): string =>
	count === 0 ? "All events" : count === 1 ? "1 event" : `${count} events`;
```

Import `deliveryStatusSchema` and `webhookEndpointIdSchema` from the contract, and `pageSizeField` from `../../lib/cursor-pager`.

- [ ] **Step 4: Endpoints view**

In `webhooks/list.tsx`:

- `TABS` (`:329-332`) becomes Endpoints / Deliveries (`view: "deliveries"`, `label: "Deliveries"`).
- The page renders `<WebhookDeliveries head={head} />` for `search.view === "deliveries"`.
- `head` is `<div className="domain-list__heading"><h1 …>Webhooks</h1><Tabs …/></div>`.
- The endpoints view follows the contract with:

```tsx
const ENDPOINT_COLUMNS: ReadonlyArray<DomainColumn<WebhookEndpointListRow>> = [
	{
		id: "endpoint",
		header: "Endpoint",
		kind: "text",
		priority: 1,
		title: (endpoint) => endpoint.url,
		cell: (endpoint) => (
			<Link
				to="/webhooks/$id"
				params={{ id: endpoint.id }}
				state={{ from: "list" }}
				className="domain-rows__link"
				translate="no"
			>
				{hostOf(endpoint.url)}
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (endpoint) => (
			<StatusBadge tone={endpoint.isActive ? "positive" : "neutral"}>
				{endpoint.isActive ? "Active" : "Inactive"}
			</StatusBadge>
		),
	},
	{
		id: "listening",
		header: "Listening to",
		kind: "count",
		priority: 2,
		cell: (endpoint) => listeningLabel(endpoint.enabledEventCount),
	},
	{
		id: "failed24h",
		header: "Failed (24h)",
		kind: "count",
		priority: 2,
		cell: (endpoint) =>
			endpoint.failedDeliveries24h > 0 ? (
				<StatusBadge tone="negative">
					{COUNT.format(endpoint.failedDeliveries24h)}
				</StatusBadge>
			) : (
				<span className="domain-cell--muted">0</span>
			),
	},
	{
		id: "description",
		header: "Description",
		kind: "text",
		priority: 3,
		title: (endpoint) => endpoint.description ?? undefined,
		cell: (endpoint) => (
			<span className="domain-cell__clip">{orDash(endpoint.description)}</span>
		),
	},
	{
		id: "apiVersion",
		header: "API version",
		kind: "id",
		priority: 3,
		cell: (endpoint) => <span translate="no">{endpoint.apiVersion}</span>,
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (endpoint) => <TimeCell iso={endpoint.createdAt} />,
	},
];
```

The status filter (`active`) is `aria-label={STATUS_FILTER_LABEL}` with `ALL_STATUSES_LABEL` first. The endpoints view's empty filter copy names status Active or Inactive, and its pager uses `noun="Endpoints"`.

- [ ] **Step 5: Create `deliveries.tsx`**

```tsx
import { Button } from "@senly/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { useDebouncer, useThrottler } from "@tanstack/react-pacer";
import { getRouteApi } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import {
	DOMAIN_LIST_LIMIT_MAX,
	deliveryStatusSchema,
} from "../../../../src/lanes/domain/contract";
import { deliveryColumns } from "../../components/delivery-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainPager } from "../../components/domain-pager";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import {
	ALL_STATUSES_LABEL,
	DELIVERY_STATUS_LABELS,
	STATUS_FILTER_LABEL,
} from "../../lib/domain-labels";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import type { ListFilter } from "../../lib/empty-filter-copy";
import {
	useDeliveryList,
	useEventTail,
	useWebhookEndpointList,
} from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";
import { LiveControl } from "../live-control";
import { deliveriesQueryFromSearch, hostOf } from "./search";
import type { WebhooksSearch } from "./search";

const route = getRouteApi("/webhooks/");

/** Throttled and debounced, as the old queue did: a burst refreshes at this pace. */
const TAIL_REFRESH_MS = 800;
const ALL_EVENTS = {} as const;
const ALL = "all";
const COLUMNS = deliveryColumns("all");

/**
 * Every endpoint's deliveries, paged like every list. "Last 24 hours" is a
 * filter, not the only window. On the newest page, runtime frames refetch the
 * list while live; an older page is a fixed slice, so it never moves.
 */
export const WebhookDeliveries = ({
	head,
}: {
	head: ReactNode;
}): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const setSearch = (patch: Partial<WebhooksSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};
	const query = useMemo(
		() => deliveriesQueryFromSearch(search, new Date()),
		[search],
	);
	const list = useDeliveryList(client, query);
	const endpoints = useWebhookEndpointList(client, {
		limit: DOMAIN_LIST_LIMIT_MAX,
	});

	const newest =
		search.starting_after === undefined && search.ending_before === undefined;
	const [paused, setPaused] = useState(false);
	const live = newest && !paused;
	const tail = useEventTail(ALL_EVENTS, live);
	const latestFrame = tail.events[tail.events.length - 1];
	const refetch = (): void => {
		void list.refetch();
	};
	const whileBusy = useThrottler(refetch, { wait: TAIL_REFRESH_MS });
	const onceSettled = useDebouncer(refetch, { wait: TAIL_REFRESH_MS });
	useEffect(() => {
		if (!live) {
			whileBusy.cancel();
			onceSettled.cancel();
			return;
		}
		if (latestFrame === undefined) return;
		whileBusy.maybeExecute();
		onceSettled.maybeExecute();
	}, [latestFrame, live, whileBusy, onceSettled]);

	const endpointHost = (id: string): string => {
		const endpoint = endpoints.data?.data.find((row) => row.id === id);
		return endpoint === undefined ? id : hostOf(endpoint.url);
	};
	const filters: ListFilter[] = [
		...(search.status === undefined
			? []
			: [
					{
						kind: "value" as const,
						label: "status",
						value: DELIVERY_STATUS_LABELS[search.status],
					},
				]),
		...(search.endpoint === undefined
			? []
			: [
					{
						kind: "value" as const,
						label: "endpoint",
						value: endpointHost(search.endpoint),
					},
				]),
		...(search.window === undefined
			? []
			: [{ kind: "value" as const, label: "time", value: "last 24 hours" }]),
	];
	const filtered = emptyFilterCopy("deliveries", filters);
	const clearFilters = (): void =>
		setSearch({
			status: undefined,
			endpoint: undefined,
			window: undefined,
			...firstPage,
		});
	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);

	return (
		<>
			<div className="domain-list__head">
				{head}
				<div className="domain-list__tools">
					<Select
						value={search.status ?? ALL}
						onValueChange={(value: unknown) => {
							const status = deliveryStatusSchema.safeParse(value);
							setSearch({
								status: status.success ? status.data : undefined,
								...firstPage,
							});
						}}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label={STATUS_FILTER_LABEL}
						>
							<SelectValue>
								{(value: unknown) => {
									const status = deliveryStatusSchema.safeParse(value);
									return status.success
										? DELIVERY_STATUS_LABELS[status.data]
										: ALL_STATUSES_LABEL;
								}}
							</SelectValue>
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={ALL}>{ALL_STATUSES_LABEL}</SelectItem>
							{deliveryStatusSchema.options.map((status) => (
								<SelectItem key={status} value={status}>
									{DELIVERY_STATUS_LABELS[status]}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<Select
						value={search.endpoint ?? ALL}
						onValueChange={(value: unknown) =>
							setSearch({
								endpoint: value === ALL ? undefined : String(value),
								...firstPage,
							})
						}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label="Filter by endpoint"
						>
							<SelectValue>
								{(value: unknown) =>
									value === ALL ? "All endpoints" : endpointHost(String(value))
								}
							</SelectValue>
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={ALL}>All endpoints</SelectItem>
							{(endpoints.data?.data ?? []).map((endpoint) => (
								<SelectItem key={endpoint.id} value={endpoint.id}>
									{hostOf(endpoint.url)}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<Select
						value={search.window ?? "any"}
						onValueChange={(value: unknown) =>
							setSearch({
								window: value === "24h" ? "24h" : undefined,
								...firstPage,
							})
						}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label="Filter by time"
						>
							<SelectValue>
								{(value: unknown) =>
									value === "24h" ? "Last 24 hours" : "Any time"
								}
							</SelectValue>
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="any">Any time</SelectItem>
							<SelectItem value="24h">Last 24 hours</SelectItem>
						</SelectContent>
					</Select>
					<div className="domain-list__group">
						<LiveControl
							live={live}
							state={tail.state}
							subject="deliveries"
							onToggle={() => {
								// Live only follows the newest page; watching from an older one jumps there.
								if (!newest) {
									setPaused(false);
									setSearch({ ...firstPage });
									return;
								}
								setPaused((on) => !on);
							}}
						/>
						<Button
							variant="ghost"
							size="icon"
							className="domain-list__refresh"
							aria-label="Refresh"
							data-busy={list.isFetching}
							onClick={refetch}
						>
							<RefreshCw size={14} aria-hidden="true" />
						</Button>
					</div>
				</div>
			</div>
			{list.error !== null ? (
				<DomainErrorPanel error={list.error} onRetry={refetch}>
					{filtered === null ? null : (
						<Button variant="outline" size="sm" onClick={clearFilters}>
							Clear filters
						</Button>
					)}
				</DomainErrorPanel>
			) : (
				<>
					<DomainListTable
						label="Deliveries"
						columns={COLUMNS}
						rows={rows}
						pending={list.isPending}
						fetching={list.isFetching}
						limit={search.limit}
						empty={
							filtered === null ? (
								<DomainEmpty
									title="No deliveries yet"
									body="Deliveries appear here as your app emits events to an endpoint."
								/>
							) : (
								<DomainEmpty
									title={filtered.title}
									body={filtered.body}
									action={
										<Button variant="outline" size="sm" onClick={clearFilters}>
											{filtered.action}
										</Button>
									}
								/>
							)
						}
					/>
					<DomainPager
						pager={pager}
						limit={search.limit}
						noun="Deliveries"
						pending={list.isPending}
						onPage={(patch) => setSearch(patch)}
						onLimit={(limit) => setSearch({ limit, ...firstPage })}
					/>
				</>
			)}
		</>
	);
};
```

Delete `queue.tsx`.

- [ ] **Step 6: Endpoint detail and delivery detail**

In `webhooks/detail.tsx`, the deliveries card's hand-written table (`:57-64` headers, rows `:206-293`) becomes:

```tsx
<DomainListTable
	label="Deliveries"
	columns={deliveryColumns("endpoint")}
	rows={deliveries.data?.data ?? []}
	pending={deliveries.isPending}
	fetching={deliveries.isFetching}
	limit={DELIVERIES_LIMIT}
	empty={
		<DomainEmpty
			title="No deliveries yet"
			body="Deliveries to this endpoint appear here."
		/>
	}
/>
```

`deliveries` is the card's existing query variable. Keep the card's own Previous/Next buttons, and set the empty `domain-pager__range` span (`:293`) to `showingLabel(pager)`.

In `webhook-deliveries/detail.tsx`:

- the status badge (`:210-214`) becomes `<DeliveryStatusBadge status={delivery.status} />`;
- the trigger field renders `DELIVERY_TRIGGER_LABELS[delivery.trigger]`;
- the response time field renders `formatDuration(delivery.responseTimeMs)`.

- [ ] **Step 7: Run the tests**

Run: `bunx vitest run packages/studio/ui/tests/webhooks-page.test.ts packages/studio/ui/tests/delivery-columns.test.ts`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add packages/studio/ui/src/routes/webhooks packages/studio/ui/src/routes/webhook-deliveries packages/studio/ui/tests/webhooks-page.test.ts
git commit -m "feat(studio): replace the 24-hour queue with a paged deliveries list" -m "The queue cut one page of 100 to the last day, so the fixture's 50 deliveries were never reachable in one place and the lane's status filter went unused. Deliveries now page like every list, with status, endpoint and last-24-hours filters, and share one column set with both detail pages."
```

---

### Wave 2 verification (orchestrator, after Tasks 7–18 land)

- [ ] **Step 1:** Run the project checks once:

  ```
  bun run --cwd packages/ui check-types && bun run --cwd packages/studio check-types && bun run --cwd apps/studio-fixture check-types
  bunx oxlint packages/studio packages/ui apps/studio-fixture
  bunx vitest run packages/ui/tests packages/studio/tests packages/studio/ui/tests
  ```

  Also check `grep -rn "PAGE_SIZES = \[25, 50, 100\]" packages/studio/ui/src/routes`: expect no match outside `database/`.

- [ ] **Step 2:** With the reseeded fixture running, dispatch four read-only verification agents (billing, catalog, payments, activity). Each drives its lists and details with the Measurement kit at 320, 768, 1024 and 1440 (900px tall), in light and dark (`Ctrl+Shift+L`), and reports:
  - `measureList()` at 1440: `rowsVisible`, at least 18 on customers, invoices, payment intents, transactions, events and deliveries (usage events reported only);
  - `measureList()` at 1024: `tableHidden ≤ 0` on every list with data, plus its `visibleHeaders` against the spec's P1+P2 set;
  - `pageOverflow ≤ 0` at all four widths;
  - `badgeContrast()` in both themes, every value ≥ 4.5, neutral below positive;
  - the contrast of one `.domain-note` and one `.domain-cell--time`, ≥ 4.5;
  - keyboard: `J` then `K` highlights the whole row (the computed row background equals `--senly-color-muted`), and Enter opens the record;
  - verbatim strings: a filtered-empty title and body per list; no raw enum in any cell or filter; no "State", "New meter", "New session" or "Filter by active";
  - `LiveControl` height on Events, Deliveries and Logs (32px);
  - details: the invoice and subscription headers, customer detail badges, the product detail Archive button's right edge inside its container at 1024 and 768, the checkout header id count, and the PI detail's M-Pesa group values on a SUCCEEDED intent.
- [ ] **Step 3:** For any list whose `tableHidden > 0` at 1024, the owning task demotes P2 columns to P3 in the spec's fallback order and re-measures. Failures go back to the owning task before wave 3.

---

# Wave 3 (one task, then the acceptance pass)

### Task 19: Delete orphaned list styles, apply queued CSS, run the acceptance pass

**Files:**

- Modify: `/home/selemondev/Work/senly-wt/tables/packages/studio/ui/src/routes/domain.css`
- Modify: any file Main assigns from CSS requests queued during wave 2 (Main lists them in the dispatch)

**Interfaces:**

- Consumes: every wave 1 and wave 2 deliverable. Produces no new names.

- [ ] **Step 1: Find the orphans**

From the worktree root, run:

```bash
for class in webhook-queue__capped webhook-queue__rows webhook-queue__row webhook-queue__cell webhook-queue__row--head webhook-queue__row--link webhook-queue__cell--type webhook-queue__cell--host webhook-queue__cell--num webhook-queue__cell--delivered events-live__bar events-live__actions events-live__feed events-live__frame domain-line--name domain-line--email domain-line--phone domain-line--id domain-line--external domain-line--date domain-rows__row--link domain-rows__email domain-rows__phone domain-rows__external domain-rows__created domain-rows__id; do printf '%s %s\n' "$class" "$(grep -rl --include='*.tsx' --include='*.ts' -- "$class" packages/studio/ui/src | wc -l)"; done
```

Expected: a count per class. Every class with 0 is orphaned.

- [ ] **Step 2: Delete them**

Delete every `domain.css` rule whose selectors are only orphaned classes, including their `@media` wrappers once those are empty. Keep a rule a live class still uses, and drop only the orphaned selector from its selector list.

- [ ] **Step 3: Make the three-area head the only head**

Run: `grep -rn 'className="domain-list__head"' packages/studio/ui/src`. Every match's first child must be a `.domain-list__heading`, or a `head` node that renders one (the webhooks tabs).

Then:

- delete the flex `.domain-list__head` rule (`display: flex … flex-wrap: wrap`);
- rename `.domain-list__head:has(> .domain-list__heading)` to `.domain-list__head` in its three uses;
- update the file's header comment (`domain.css:1-8`), which says "44px rows", to say the lists use the Table's compact 36px rows.

- [ ] **Step 4: Apply queued requests**

Apply each CSS request Main forwarded from wave 2, exactly as worded, and check it against §1 of the interface-craft rules (placement only, tokens only).

- [ ] **Step 5: Full checks**

```
bun run --cwd packages/ui check-types && bun run --cwd packages/studio check-types && bun run --cwd apps/studio-fixture check-types
bunx oxlint packages/studio packages/ui apps/studio-fixture
bunx vitest run packages/ui/tests packages/studio/tests packages/studio/ui/tests
```

Expected: clean. Docker-gated suites pass or report "Docker is not available".

- [ ] **Step 6: Commit**

```bash
git add packages/studio/ui/src/routes/domain.css
git commit -m "refactor(studio): drop list styles the shared table replaced" -m "The queue grid, the events live card and the per-column skeleton widths no longer have markup. Every list head now uses the three-area layout that keeps Create on the title row."
```

- [ ] **Step 7: Acceptance pass (orchestrator dispatches four read-only agents in parallel)**

With the reseeded fixture, the connector and the dev UI running, measure spec §6 with the Measurement kit and report every number verbatim:

| #   | Criterion                                               | Where                                                                                                             | Pass                                                                                                                |
| --- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| 1   | `rowsVisible` at 1440×900                               | customers, invoices, payment intents, transactions, events, deliveries                                            | ≥ 18 each; usage events reported                                                                                    |
| 2   | `tableHidden` at 1024×900                               | all 14 lists with data                                                                                            | ≤ 0 each                                                                                                            |
| 3   | `pageOverflow`                                          | all 14 lists, `/nope-route`, `/database/customers` at 320/768/1024/1440                                           | ≤ 0 each                                                                                                            |
| 4   | `badgeContrast()`, `.domain-note`, `.domain-cell--time` | one list per tone, light and dark                                                                                 | ≥ 4.5; neutral < positive                                                                                           |
| 5   | `laneTiming(...)` median of 5 at `limit=100`            | customers, products, webhook endpoints, payment intents, transactions, deliveries with `created_after`            | < 400ms each                                                                                                        |
| 6   | Keyboard                                                | J/K row highlight, Enter opens; `[data-cell-popover]` tabIndex −1 and Space opens; forget dialog focus on Cancel  | all true                                                                                                            |
| 7   | Copy scan                                               | `document.body.innerText` on every list                                                                           | no PAYMENT, COMPLETED, DARAJA, SUCCEEDED, RETRYING, TRIALING, VOID, State, New meter, New session, Filter by active |
| 8   | `lastRowToPager`                                        | `/meters`                                                                                                         | ≤ 32                                                                                                                |
| 9   | `LiveControl` button height                             | Events, Deliveries, Logs                                                                                          | 32px                                                                                                                |
| 10  | Explorer                                                | `/database/customers` fully visible columns at 1440; table list folded at 1024; rail stays collapsed after reload | ≥ 7 of 12; true; true                                                                                               |

Anything not exercised is reported as "not verified", never as passing.

---

## Self-review

**Spec coverage (spec section → task):**

- §1.1 density → Tasks 1 and 3; the override is deleted in Task 3, related tables in Tasks 3, 7, 13, 16 and 18.
- §1.2 page size → Tasks 2 and 4, and every wave 2 `search.ts`.
- §1.3 short lists → Task 3.
- §1.4 column model → Task 3, used in Tasks 7–18.
- §1.5 priority hiding → Task 3, priorities in Tasks 7–18.
- §1.6 time → Tasks 2 and 3.
- §1.7 status system → Tasks 2 and 3; labels used in Tasks 7, 13, 14, 16 and 18.
- §1.8 focus, hover and sticky → Task 1.
- §1.9 empty copy → Task 2, used in every list task.
- §1.10 toolbar → Task 3 (CSS), every list task (markup), Task 19 (base).
- §2.1–2.4 lane → Task 4.
- §2.5 fixture → Task 4.
- §3.1–3.14 tables → Tasks 13, 14, 15, 7, 8, 9, 10, 10, 11, 12, 16, 17, 18 and 18.
- §4.1 detail pages → Tasks 7, 8, 9, 10, 13, 14, 15, 16 and 18.
- §4.2 explorer → Task 6.
- §4.3 live tail → Task 16.
- §4.4 shell → Task 5.
- §4.5 copy → Tasks 10, 11, 12 and 15; status headers in every list task.
- §6 acceptance → the wave 1 and wave 2 verifications and Task 19 Step 7.

**Placeholder scan:** no TBD, TODO or "similar to". Where an existing file's local name was not reproduced (the transaction detail's JSON block component, the endpoint card's query variable), the step names the exact line range that holds it.

**Type consistency:** these names are spelled identically wherever they appear:

- `DomainColumn`, `DomainListTable`, `DomainEmpty`, `DomainPager`;
- `TimeCell`, `StatusBadge`, `StatusCell`, `CustomerCell`, `useCustomerLabel`;
- `deliveryColumns`, `DeliveryStatusBadge`, `deliveryWhen`, `responseCodeTone`;
- `formatListTime`, `formatListDate`, `listTimeTitle`, `formatRelativeTime`, `formatDuration`, `isPastDue`;
- `emptyFilterCopy`, `ListFilter`, `pageSizeField`, `PageSize`, `isPageSize`;
- `CustomerListRow`, `ProductListRow`, `WebhookEndpointListRow`, `createdAfter`/`created_after`, `invoiceBadge`, `usePersistedFlag`.
