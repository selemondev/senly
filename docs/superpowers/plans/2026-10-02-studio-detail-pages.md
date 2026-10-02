# Studio Detail Pages Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** All 13 Studio detail pages share one header, field grid, card order, actions model, skeleton and error state. Related tables use the list column model. Every correctness bug from the six detail audits is fixed.

**Architecture:**

- **Wave 1** lands the shared layer as three disjoint tasks:
  - pure helpers, labels, the error panel and the shell focus/title change;
  - the shared components and `domain.css`;
  - the lane changes: subscription plan totals, the customer timeline and customer search tokens.
- **Wave 2** moves the 13 pages onto that layer in six disjoint page groups.
- **Wave 3** deletes the CSS the migrations orphaned, applies queued CSS requests, and runs the acceptance pass.

**Tech Stack:** React 19, TanStack Router (`createLink`), TanStack Query, zod 4, `@senly/ui` (Base UI: Button, Card, Table, DropdownMenu, Tooltip, AlertDialog, Skeleton), Vitest, Bun, PostgreSQL through the Senly adapter (Docker-gated integration tests).

**Spec:** `docs/superpowers/specs/2026-10-02-studio-detail-pages-design.md`. Executors read the spec section each task cites; it holds the measured baselines, the per-page column tables (§4) and the bug checks (§7).

## Global Constraints

- **Worktree:** `/home/selemondev/Work/senly-wt/details`, branch `feat/studio-detail-pages`. Use absolute paths under this worktree for every read, edit and command. Relative paths resolve to the main checkout `/home/selemondev/Work/senly`, which is the wrong tree.
- **Rules:** read `.omp/rules/interface-craft.md` (`rule://interface-craft`) before any UI or CSS change. Laws of UX govern every layout decision (spec "Laws applied").
- **CSS:** page CSS places components and never overrides a component's colour, border, radius, padding, font or shadow. Colours come from `--senly-*` tokens only. The one sanctioned colour layer is `.domain-status[data-tone]`.
- **Lists spec stays in force:**
  - 36px compact rows; `TimeCell` for every time;
  - `StatusBadge` tones (positive SUCCEEDED/COMPLETED/COMPLETE/ACTIVE/PAID/TRIALING; negative FAILED/UNPAID/UNCOLLECTIBLE; warning REQUIRES_ACTION/PAST_DUE/INCOMPLETE/RETRYING; neutral everything else);
  - `DomainColumn` kinds and priorities: `@container (width < 56rem)` hides P3, `(width < 40rem)` hides P2.
- **Header:**
  - row 1 = h1 + status + actions (min-height 28px);
  - row 2 = meta + `IdChip` last (min-height 24px);
  - back link 8px above row 1; rows 5px apart.
  - `.domain-detail` gap is 32px at ≥40rem and 24px below; fields gap 16px.
- **Actions:**
  - at most 1 primary (`variant="default"`) and 2 secondary (`outline`); everything else goes in the ⋯ menu, with destructive items last;
  - no `variant="destructive"` outside an `AlertDialog`;
  - a disabled action shows its reason in a visible Tooltip and keeps `focusableWhenDisabled`;
  - the read-only reason is `READ_ONLY_REASON` = `"this connector is read-only"`.
- **Copy:**
  - "Created {date}" is the one stamp wording;
  - the facts card is titled "Details";
  - labels use "ID" (never "id") and no "at" ("Completed", not "Completed at");
  - empty related lists read "No {plural} for this {record} yet.";
  - the cap note reads "Showing newest {n} of {total}" or "Showing newest {n}", then " · View all";
  - curly quotes, `…`, and U+2212 for negative money.
- **Tests:**
  - keep only a test a plausible bug would fail: pure helpers, lane mapping and aggregates (Docker-gated integration through `integrationUnavailableReason()`), and the amount computation;
  - tests the change makes wrong are fixed or deleted;
  - no browser test suites; UI is verified by driving the running app with the Measurement kit.
- **Commands** (from the worktree root):
  - one test file: `bunx vitest run <path>`;
  - typecheck and lint run once per wave by Main: `bun run --cwd packages/studio check-types`, `bunx oxlint packages/studio packages/ui`;
  - format your own files before each commit: `bunx oxfmt <the files you own>` (code blocks in this plan are written compactly; `oxfmt` lays them out).

  Executors run only the scoped test files their task names.

- **Commits:**
  - conventional (`feat(studio): …`, `fix(studio): …`);
  - the body says why in 1–3 sentences, wrapped at 100;
  - never mention plans, specs, tasks, waves, audits or `docs/superpowers`.
- **The git index is shared:** before `git commit`, ask Main for "index granted" (`write agent://Main`), then commit only the files your task owns.
- **File ownership:**
  - every file belongs to exactly one task per wave (table below);
  - a task that needs a change in a file it does not own messages Main with the exact change, and never edits the file;
  - in wave 2 nobody edits `routes/domain.css`: each task lists the CSS it needs under "Queued CSS requests" in its final report, and Task 10 applies them.
- **Intra-wave dependency:** Task 2 imports Task 1's exports (named below). It writes its files first and typechecks only after Main reports "Task 1 landed". Wave 2 starts after the wave 1 verification passes.

### Measurement kit (wave verifications and Task 11)

- **Dev UI:** `bun run dev:ui` in `packages/studio`, port 4400.
- **Fixture:** in `apps/studio-fixture` run `bun run up && bun run seed`, then from the root `bunx senly-studio ./apps/studio-fixture/src/senly.ts --dev-ui --no-open` and open its "Dev UI pairing" URL.
- **Theme:** switch with the app's `Ctrl+Shift+L`.
- **Contrast helpers:** reuse `toRgba`, `effectiveBackground`, `luminance`, `contrast` and `badgeContrast` from `docs/superpowers/plans/2026-10-01-studio-fuller-tables.md` lines 226–280 (paste them first).

Then paste into `tab.evaluate`:

```js
const measureDetail = () => {
	const root = document.querySelector(".domain-detail");
	if (root === null) return null;
	const top = (el) =>
		el === null ? null : Math.round(el.getBoundingClientRect().top);
	const h1 = root.querySelector("h1");
	const kids = [...root.children];
	const active = document.activeElement;
	return {
		pageOverflow: document.documentElement.scrollWidth - innerWidth,
		h1Top: top(h1),
		h1Count: root.querySelectorAll("h1").length,
		h1TabIndex: h1?.tabIndex ?? null,
		firstCardTop: top(root.querySelector(".domain-card")),
		groupGaps: kids
			.slice(1)
			.map((el, i) =>
				Math.round(
					el.getBoundingClientRect().top -
						kids[i].getBoundingClientRect().bottom,
				),
			),
		title: document.title,
		active: `${active?.tagName}${active?.id ? `#${active.id}` : ""}`,
		busy: root.getAttribute("aria-busy"),
		tables: [...root.querySelectorAll(".senly-table__container")].map((c) => ({
			label: c.querySelector("table")?.getAttribute("aria-label"),
			hidden: c.scrollWidth - c.clientWidth,
			focusable: c.tabIndex === 0,
		})),
		redOutsideDialogs: [
			...document.querySelectorAll('[data-variant="destructive"]'),
		].filter((e) => !e.closest('[role="alertdialog"]')).length,
		filledInHeader: root.querySelectorAll(
			'.domain-detail__head [data-variant="default"]',
		).length,
		fieldTracks: [...root.querySelectorAll(".domain-card")].map((card) => [
			...new Set(
				[...card.querySelectorAll(".domain-field__label")].map((l) =>
					Math.round(l.getBoundingClientRect().left),
				),
			),
		]),
	};
};
```

Widths: 320, 768, 1024 and 1440, at 900px tall. Report every number verbatim; anything not exercised is "not verified".

## File ownership by wave

`ui/` means `packages/studio/ui/`; `lane/` means `packages/studio/src/lanes/domain/`; `tests/` means `packages/studio/tests/`.

| Wave | Task                                  | Owns                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | 1 helpers, labels, error panel, shell | `ui/src/lib/detail-copy.ts` (new), `ui/tests/detail-copy.test.ts` (new), `ui/src/lib/domain-labels.ts`, `ui/src/routes/customers/errors.tsx`, `ui/src/shell/root-layout.tsx`                                                                                                                                                                                                                                                                       |
| 1    | 2 shared components + CSS             | `ui/src/components/detail-page.tsx` (new), `detail-fields.tsx` (new), `detail-actions.tsx` (new), `json-card.tsx` (new), `related-cards.tsx`, `domain-columns.ts`; `ui/src/routes/domain.css`                                                                                                                                                                                                                                                      |
| 1    | 3 lane                                | `lane/contract.ts`, `lane/read.ts`; `tests/domain-subscriptions-mapping.test.ts`, `tests/domain-reads-phase3.test.ts`, and the plan assertions only in `tests/domain-reads-subscriptions.test.ts`, `tests/domain-subscriptions-contract.test.ts`, `tests/domain-writes-subscriptions.test.ts`, `tests/domain-lane.test.ts`; `ui/src/routes/subscriptions/format.ts`, `ui/src/routes/subscriptions/list.tsx`, `ui/tests/subscriptions-page.test.ts` |
| 2    | 4 customers + subscriptions           | `ui/src/routes/customers/detail.tsx`, `ui/src/routes/subscriptions/detail.tsx`, `ui/src/routes/subscriptions/write.tsx`; `ui/tests/customer-detail-phase3.test.ts`, `ui/tests/router-phase3.test.ts` (its `relatedTarget` cases only)                                                                                                                                                                                                              |
| 2    | 5 invoices + checkout                 | `ui/src/routes/invoices/detail.tsx`, `invoices/write.tsx`, `invoices/format.ts`; `ui/src/routes/checkout-sessions/detail.tsx`; `ui/src/components/catalog-pickers.tsx`; `ui/tests/invoices-page.test.ts`, `ui/tests/invoice-status.test.ts`                                                                                                                                                                                                        |
| 2    | 6 payment intents + transactions      | `ui/src/routes/payment-intents/detail.tsx`, `payment-intents/format.ts`; `ui/src/routes/transactions/detail.tsx`; `ui/tests/payment-intents-page.test.ts`, `ui/tests/transactions-page.test.ts`                                                                                                                                                                                                                                                    |
| 2    | 7 products + prices                   | `ui/src/routes/products/detail.tsx`, `products/write.tsx`; `ui/src/routes/prices/detail.tsx`, `prices/write.tsx`; `ui/tests/products-page.test.ts`, `ui/tests/prices-page.test.ts`                                                                                                                                                                                                                                                                 |
| 2    | 8 discounts + meters                  | `ui/src/routes/discounts/detail.tsx`; `ui/src/routes/meters/detail.tsx`, `meters/write.tsx`; `ui/tests/discounts-page.test.ts`                                                                                                                                                                                                                                                                                                                     |
| 2    | 9 events + webhooks + deliveries      | `ui/src/routes/events/detail.tsx`, `events/format.ts` (new); `ui/src/routes/webhooks/detail.tsx`; `ui/src/routes/webhook-deliveries/detail.tsx`; `ui/src/shell/nav.ts`; `ui/src/router.tsx`; `ui/tests/events-page.test.ts`, `ui/tests/nav-title.test.ts`                                                                                                                                                                                          |
| 3    | 10 CSS cleanup + queued requests      | `ui/src/routes/domain.css`; any file Main assigns from queued requests                                                                                                                                                                                                                                                                                                                                                                             |
| 3    | 11 acceptance pass                    | read-only (drives the app); reports to Main                                                                                                                                                                                                                                                                                                                                                                                                        |

No file appears twice within a wave. `nav.ts` has one owner (Task 9). `domain.css` has one owner per wave (Task 2, nobody in wave 2, then Task 10).

---

# Wave 1 (three tasks in parallel)

### Task 1: Detail helpers, labels, error panel, shell focus and title

**Files:**

- Create: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/lib/detail-copy.ts`
- Create: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/tests/detail-copy.test.ts`
- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/lib/domain-labels.ts` (append)
- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/routes/customers/errors.tsx:148-199`
- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/shell/root-layout.tsx:530-548`

**Interfaces:**

- Produces (`lib/detail-copy.ts`):
  - `READ_ONLY_REASON: string`
  - `JSON_COLLAPSED_LINES: 12`
  - `disabledActionLabel(name: string, reason: string): string`
  - `reasonSentence(reason: string): string`
  - `orderMenuItems<T extends { destructive?: boolean | undefined }>(items: ReadonlyArray<T>): T[]`
  - `type RelatedCount = { shown: number; limit?: number | undefined; total?: number | null | undefined }`
  - `relatedCountLabel(count: RelatedCount): string`
  - `relatedCapNote(count: RelatedCount): string | null`
  - `detailDocumentTitle(input: { label: string; section: string; notFound?: boolean }): string`
  - `physicalId(id: string): string`
  - `jsonText(value: unknown): string | null`
  - `jsonLineCount(text: string): number`
- Produces (`lib/domain-labels.ts`): `LEDGER_ACCOUNT_LABELS`, `ledgerAccountLabel(account: string): string`, `LEDGER_SOURCE_LABELS`, `ledgerSourceLabel(source: string): string`, `REFUND_REASON_LABELS`, `refundReasonLabel(reason: string | null): string`.
- Produces (`routes/customers/errors.tsx`): `DomainErrorPanel` props `headingLevel?: 1 | 2` (default 2) and `showBack?: boolean` (default true); `isRecordNotFound(error: Error): boolean`.
- Produces (shell): route-change focus goes to `main [data-landing]`, falling back to `<main>`. The shell's path title is set in a layout effect.

- [ ] **Step 1: Write the failing test**

`/home/selemondev/Work/senly-wt/details/packages/studio/ui/tests/detail-copy.test.ts`:

```ts
import { describe, expect, it } from "vitest";

import {
	detailDocumentTitle,
	jsonLineCount,
	jsonText,
	orderMenuItems,
	physicalId,
	reasonSentence,
	relatedCapNote,
	relatedCountLabel,
} from "../src/lib/detail-copy";

describe("relatedCountLabel", () => {
	it("prints a known total over the rows shown", () => {
		expect(relatedCountLabel({ shown: 10, limit: 10, total: 100 })).toBe("100");
	});
	it("says 10+ when a capped list is full and the total is unknown", () => {
		expect(relatedCountLabel({ shown: 10, limit: 10 })).toBe("10+");
		expect(relatedCountLabel({ shown: 10, limit: 10, total: null })).toBe(
			"10+",
		);
	});
	it("prints the row count below the cap or without one", () => {
		expect(relatedCountLabel({ shown: 9, limit: 10 })).toBe("9");
		expect(relatedCountLabel({ shown: 40 })).toBe("40");
	});
});

describe("relatedCapNote", () => {
	it("names the total when the lane has one, else only what is shown", () => {
		expect(relatedCapNote({ shown: 10, limit: 10, total: 1240 })).toBe(
			"Showing newest 10 of 1,240",
		);
		expect(relatedCapNote({ shown: 10, limit: 10 })).toBe("Showing newest 10");
	});
	it("says nothing when every row is shown", () => {
		expect(relatedCapNote({ shown: 9, limit: 10 })).toBeNull();
		expect(relatedCapNote({ shown: 10, limit: 10, total: 10 })).toBeNull();
		expect(relatedCapNote({ shown: 40 })).toBeNull();
	});
});

describe("detailDocumentTitle", () => {
	it("leads with the record, or says not found", () => {
		expect(
			detailDocumentTitle({ label: "INV-1012", section: "Invoices" }),
		).toBe("INV-1012 · Invoices · Senly Studio");
		expect(
			detailDocumentTitle({ label: "", section: "Customers", notFound: true }),
		).toBe("Not found · Customers · Senly Studio");
	});
});

describe("orderMenuItems", () => {
	it("moves destructive items last and keeps each group's order", () => {
		const items = [
			{ id: "delete", destructive: true },
			{ id: "open" },
			{ id: "archive", destructive: true },
			{ id: "checkout", destructive: false },
		];
		expect(orderMenuItems(items).map((item) => item.id)).toEqual([
			"open",
			"checkout",
			"delete",
			"archive",
		]);
	});
});

describe("jsonText", () => {
	it("skips values with nothing to show", () => {
		for (const empty of [null, undefined, "  ", {}, [], "{}"])
			expect(jsonText(empty)).toBeNull();
	});
	it("pretty-prints objects and JSON strings alike", () => {
		expect(jsonText({ received: true })).toBe('{\n  "received": true\n}');
		expect(jsonText('{"received":true}')).toBe('{\n  "received": true\n}');
	});
	it("keeps a body that is not JSON as it was sent", () => {
		expect(jsonText("Bad Gateway")).toBe("Bad Gateway");
	});
});

describe("small helpers", () => {
	it("counts lines, turns a reason into one sentence, and strips the public prefix", () => {
		expect(jsonLineCount("{}")).toBe(1);
		expect(jsonLineCount('{\n  "a": 1\n}')).toBe(3);
		expect(reasonSentence("this connector is read-only")).toBe(
			"This connector is read-only.",
		);
		expect(reasonSentence("Add a line first.")).toBe("Add a line first.");
		expect(physicalId("cus_0199a0a0-0000-7000-8000-000000000002")).toBe(
			"0199a0a0-0000-7000-8000-000000000002",
		);
		expect(physicalId("bare")).toBe("bare");
	});
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `bunx vitest run packages/studio/ui/tests/detail-copy.test.ts`
Expected: FAIL, `Failed to resolve import "../src/lib/detail-copy"`.

- [ ] **Step 3: Write `lib/detail-copy.ts`**

```ts
/** Copy and formatting decisions every detail page shares, kept pure so the wording and cap arithmetic are tested once. */

const COUNT = new Intl.NumberFormat("en-US");

/** Read after "— unavailable, " in a disabled write's accessible name. */
export const READ_ONLY_REASON = "this connector is read-only";

/** A JSON block longer than this many lines starts collapsed. */
export const JSON_COLLAPSED_LINES = 12;

/** "Edit customer — unavailable, this connector is read-only". */
export const disabledActionLabel = (name: string, reason: string): string =>
	`${name} — unavailable, ${reason}`;

/** A reason clause as a sentence a tooltip can show on its own. */
export const reasonSentence = (reason: string): string => {
	const trimmed = reason.trim();
	if (trimmed === "") return trimmed;
	const capital = `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}`;
	return /[.!?]$/.test(capital) ? capital : `${capital}.`;
};

/** Destructive items last, behind the separator; each group keeps its order. */
export const orderMenuItems = <T extends { destructive?: boolean | undefined }>(
	items: ReadonlyArray<T>,
): T[] => [
	...items.filter((item) => item.destructive !== true),
	...items.filter((item) => item.destructive === true),
];

export type RelatedCount = {
	shown: number;
	/** The cap the lane applied; absent for an uncapped list. */
	limit?: number | undefined;
	/** The whole count, when the lane knows it. */
	total?: number | null | undefined;
};

const hasTotal = (
	count: RelatedCount,
): count is RelatedCount & { total: number } =>
	count.total !== null && count.total !== undefined;

const isCapped = (count: RelatedCount): boolean =>
	hasTotal(count)
		? count.total > count.shown
		: count.limit !== undefined && count.shown >= count.limit;

/** The card's count badge: the total when known, "10+" when the cap hid it. */
export const relatedCountLabel = (count: RelatedCount): string => {
	if (hasTotal(count)) return COUNT.format(count.total);
	const shown = COUNT.format(count.shown);
	return isCapped(count) ? `${shown}+` : shown;
};

/** The note under a capped list; null when every row is on screen. */
export const relatedCapNote = (count: RelatedCount): string | null => {
	if (!isCapped(count)) return null;
	const shown = COUNT.format(count.shown);
	return hasTotal(count)
		? `Showing newest ${shown} of ${COUNT.format(count.total)}`
		: `Showing newest ${shown}`;
};

/** Most specific first, so a row of truncated tabs stays tellable apart. */
export const detailDocumentTitle = ({
	label,
	section,
	notFound = false,
}: {
	label: string;
	section: string;
	notFound?: boolean;
}): string =>
	[notFound ? "Not found" : label, section, "Senly Studio"].join(" · ");

/** The uuid a public id wraps: what `events.object_id` stores. */
export const physicalId = (id: string): string => {
	const underscore = id.indexOf("_");
	return underscore === -1 ? id : id.slice(underscore + 1);
};

const isEmptyJson = (value: unknown): boolean => {
	if (value === null || value === undefined) return true;
	if (Array.isArray(value)) return value.length === 0;
	return typeof value === "object" && Object.keys(value).length === 0;
};

/**
 * A JSON block's text, or null when there is nothing to show. A string that
 * parses as an object or array is pretty-printed; any other string (a
 * plain-text response body) is shown as it was sent.
 */
export const jsonText = (value: unknown): string | null => {
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (trimmed === "") return null;
		try {
			const parsed: unknown = JSON.parse(trimmed);
			if (typeof parsed === "object" && parsed !== null)
				return isEmptyJson(parsed) ? null : JSON.stringify(parsed, null, 2);
		} catch {
			// Not JSON: shown verbatim below.
		}
		return value;
	}
	return isEmptyJson(value) ? null : JSON.stringify(value, null, 2);
};

export const jsonLineCount = (text: string): number => text.split("\n").length;
```

- [ ] **Step 4: Run the test to see it pass**

Run: `bunx vitest run packages/studio/ui/tests/detail-copy.test.ts`
Expected: PASS.

- [ ] **Step 5: Append the labels to `lib/domain-labels.ts`**

Reuse the file's `sentenceCase` (defined at `:10`). These are copies of enum names, so they get no test.

```ts
/** `ledger_account` (`packages/senly/src/generated/drizzle/pg/enums.ts:178-185`). */
export const LEDGER_ACCOUNT_LABELS: Record<string, string> = {
	MPESA_CLEARING: "M-Pesa clearing",
	CUSTOMER_RECEIVABLE: "Customer receivable",
	REVENUE: "Revenue",
	REFUNDS_PAYABLE: "Refunds payable",
	CREDITS_LIABILITY: "Credits liability",
	VAT_PAYABLE: "VAT payable",
};
export const ledgerAccountLabel = (account: string): string =>
	LEDGER_ACCOUNT_LABELS[account.toUpperCase()] ?? sentenceCase(account);

/** What wrote a ledger leg, as `ledger_entries.source_type` stores it. */
export const LEDGER_SOURCE_LABELS: Record<string, string> = {
	payment_intent: "Payment intent",
	refund: "Refund",
};
export const ledgerSourceLabel = (source: string): string =>
	LEDGER_SOURCE_LABELS[source.toLowerCase()] ?? sentenceCase(source);

/** `refund_reason` (`enums.ts:163-168`). */
export const REFUND_REASON_LABELS: Record<string, string> = {
	REQUESTED_BY_CUSTOMER: "Requested by customer",
	DUPLICATE: "Duplicate",
	FRAUDULENT: "Fraudulent",
	OTHER: "Other",
};
export const refundReasonLabel = (reason: string | null): string =>
	reason === null
		? "—"
		: (REFUND_REASON_LABELS[reason.toUpperCase()] ?? sentenceCase(reason));
```

- [ ] **Step 6: Give `DomainErrorPanel` an h1 mode and add `isRecordNotFound`**

In `routes/customers/errors.tsx` (`:148-199`), keep `backToList`, `explainDomainError`, the imports and the rest of the JSX, and make exactly these changes:

```tsx
/** The lane's "that record does not exist" family: `unknown_customer`, … */
export const isRecordNotFound = (error: Error): boolean =>
	error instanceof DomainLaneError && error.code.startsWith("unknown_");

// 1. Props gain two optional members:
//      /** 1 on a detail page, where the panel is the whole view. */
//      headingLevel?: 1 | 2;   (default 2)
//      /** False where the page already has a back link to the same list. */
//      showBack?: boolean;     (default true)
// 2. Replace the `back`/`retry` lines (`:159-160`) with:
const listLink = backToList(code);
const back = showBack ? listLink : null;
// A record that does not exist will not exist on a retry either.
const retry = listLink === null ? onRetry : undefined;
const Heading = headingLevel === 1 ? "h1" : "h2";
// 3. The title element (`:166`) becomes:
<Heading
	className="domain-error__title"
	tabIndex={headingLevel === 1 ? -1 : undefined}
	data-landing={headingLevel === 1 ? "" : undefined}
>
	{copy.title}
</Heading>;
```

- [ ] **Step 7: Shell: title in a layout effect, focus on the view's landing**

In `shell/root-layout.tsx`, add `useLayoutEffect` to the `react` import and replace `:530-548` with:

```tsx
// A route change names the tab before any page effect runs: layout effects
// all run before passive ones, so a detail page's own title (set in a
// passive effect once its record loads) always lands after this one.
useLayoutEffect(() => {
	document.title = pageTitle(location.pathname, {
		notFound: isUnmatched(router, location.pathname),
	});
}, [location.pathname, router]);

// After the first load, focus moves to the new view so a keyboard or
// screen reader lands on it: the view's `[data-landing]` heading when it
// has rendered one, otherwise `<main>` (a detail page hands focus on to its
// heading when that arrives later). A route that opened its own dialog (a
// detail sheet) keeps the focus that dialog took.
useEffect(() => {
	if (firstPath.current) {
		firstPath.current = false;
		return;
	}
	const frame = requestAnimationFrame(() => {
		const active = document.activeElement;
		if (active?.closest('[role="dialog"]:not(.studio-drawer)')) return;
		const main = mainRef.current;
		const landing = main?.querySelector<HTMLElement>("[data-landing]") ?? main;
		landing?.focus({ preventScroll: true });
	});
	return () => cancelAnimationFrame(frame);
}, [location.pathname]);
```

- [ ] **Step 8: Run the scoped tests**

Run: `bunx vitest run packages/studio/ui/tests/detail-copy.test.ts packages/studio/ui/tests/domain-labels.test.ts packages/studio/ui/tests/nav-title.test.ts`
Expected: PASS.

- [ ] **Step 9: Commit (after "index granted")**

```bash
git add packages/studio/ui/src/lib/detail-copy.ts packages/studio/ui/tests/detail-copy.test.ts packages/studio/ui/src/lib/domain-labels.ts packages/studio/ui/src/routes/customers/errors.tsx packages/studio/ui/src/shell/root-layout.tsx
git commit -m "feat(studio): add shared detail copy helpers and land focus on the view heading" -m "Detail pages need one cap note, one count badge and one tab title, and a route change should land a keyboard reader on the record's heading instead of the frame. The error panel can now be a page's h1 without repeating the back link."
```

---

### Task 2: Shared detail components and `domain.css`

**Files:**

- Create: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/components/detail-page.tsx`
- Create: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/components/detail-fields.tsx`
- Create: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/components/detail-actions.tsx`
- Create: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/components/json-card.tsx`
- Modify (rewrite): `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/components/related-cards.tsx`
- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/components/domain-columns.ts:16-25`
- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/routes/domain.css` (ranges per step)
- Test: none. These are components whose behaviour is verified by driving the app; their pure decisions live in Task 1's tested helpers.

**Interfaces:**

- Consumes: Task 1's `lib/detail-copy.ts` exports, `DomainErrorPanel({ headingLevel, showBack })` and `isRecordNotFound` (signatures in Task 1). Existing: `IdChip`, `useCopy`, `CopyIcon` (`routes/customers/copy.tsx`), `useBackToList` (`routes/customers/back-to-list.ts`), `TimeCell`, `StatusBadge`, `DeliveryStatusBadge`, `JsonCode`, `cellClassName`, `headerClassName`.
- Produces:
  - `detail-page.tsx`:
    - `DetailPage({ title: string; section: string; children })`
    - `DetailHeader(props: DetailHeaderProps)`
    - `DetailBackLink` (a TanStack `createLink` component: `to`, `search`, `params`, children = label)
    - `DetailStamp({ children; title? })`, `CreatedStamp({ iso: string })`
    - `DetailSkeleton({ back: ReactNode; cards: ReadonlyArray<SkeletonCard> })`, `type SkeletonCard`
    - `DetailError({ back; section; error; onRetry })`
    - `useDocumentTitle(label: string | null, section: string, notFound?: boolean)`
  - `detail-fields.tsx`: `FieldGrid({ children })`, `Field(props: FieldProps)`, `FieldGroup({ title; children })`, `timeValue(iso: string | null): ReactElement | null`.
  - `detail-actions.tsx`: `DetailActions({ primary?, secondary?, menu?, menuLabel })`, `type DetailAction`, `type DetailMenuItem`.
  - `json-card.tsx`: `JsonCard({ title: string; sections: ReadonlyArray<{ label: string; value: unknown }> })`.
  - `related-cards.tsx`:
    - `RelatedCard<T>(props: RelatedCardProps<T>)`, `RelatedTable<T>({ label, columns, rows, stickyLastColumn? })`;
    - `PaymentIntentsCard({ intents, record, limit?, viewAll?, empty? })`, `type RelatedPaymentIntent`;
    - `TimelineCard({ events, record, viewAll? })`.

    The old `PaymentIntentsCard({ intents, record })` and `TimelineCard({ events, record })` calls still compile, so no current page breaks before wave 2.

  - `domain-columns.ts`: `DomainColumn.hideHeader?: boolean`.

- [ ] **Step 1: `DomainColumn.hideHeader`**

In `components/domain-columns.ts`, add to the `DomainColumn` type after `className`:

```ts
	/** The header names the column for screen readers only (row actions). */
	hideHeader?: boolean;
```

- [ ] **Step 2: Write `components/detail-fields.tsx`**

```tsx
import type { ReactElement, ReactNode } from "react";

import { TimeCell } from "./time-cell";

/** A card's label-value grid; `auto-fill` keeps empty tracks, so every card on a page shares column edges. */
export const FieldGrid = ({
	children,
}: {
	children: ReactNode;
}): ReactElement => <div className="domain-fields">{children}</div>;

/** A titled group of fields inside a card (the payment intent's M-Pesa). */
export const FieldGroup = ({
	title,
	children,
}: {
	title: string;
	children: ReactNode;
}): ReactElement => (
	<>
		<h3 className="domain-card__subtitle">{title}</h3>
		<FieldGrid>{children}</FieldGrid>
	</>
);

export type FieldProps = {
	label: string;
	/** `null`, `undefined` or `""` read as a muted "—". */
	value: ReactNode;
	/** Ids, keys and URLs: mono, never translated. */
	mono?: boolean;
	/** One line with an ellipsis; pass the whole value as `title`. */
	truncate?: boolean;
	title?: string | undefined;
	span?: "full";
	/** Lifecycle stamps and inapplicable facts leave the grid instead. */
	hideWhenNull?: boolean;
};

export const Field = ({
	label,
	value,
	mono = false,
	truncate = false,
	title,
	span,
	hideWhenNull = false,
}: FieldProps): ReactElement | null => {
	const empty = value === null || value === undefined || value === "";
	if (empty && hideWhenNull) return null;
	const classes = ["domain-field__value"];
	if (empty) classes.push("domain-field__value--empty");
	if (!empty && mono) classes.push("domain-field__value--mono");
	if (!empty && truncate) classes.push("domain-field__value--truncate");
	return (
		<div
			className={
				span === "full" ? "domain-field domain-field--full" : "domain-field"
			}
		>
			<span className="domain-field__label">{label}</span>
			<div
				className={classes.join(" ")}
				title={empty ? undefined : title}
				translate={mono && !empty ? "no" : undefined}
			>
				{empty ? "—" : value}
			</div>
		</div>
	);
};

/** A field's timestamp in the list format, the full instant in its title. */
export const timeValue = (iso: string | null): ReactElement | null =>
	iso === null ? null : <TimeCell iso={iso} />;
```

- [ ] **Step 3: Write `components/detail-actions.tsx`**

```tsx
import { Button } from "@senly/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@senly/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@senly/ui/tooltip";
import { Ellipsis, LoaderCircle } from "lucide-react";
import { Fragment } from "react";
import type { ReactElement, ReactNode } from "react";

import {
	disabledActionLabel,
	orderMenuItems,
	reasonSentence,
} from "../lib/detail-copy";

/** A header button. */
export type DetailAction = {
	id: string;
	/** The visible verb phrase: "Edit", "Finalize invoice". */
	label: string;
	/** The accessible name when the label is short: "Edit customer". */
	name?: string;
	icon?: ReactNode;
	onSelect: () => void;
	/** A lower-case clause: "this connector is read-only". */
	disabledReason?: string | null;
	pending?: boolean;
};

/** A ⋯ menu entry. Destructive entries sort last and are never coloured. */
export type DetailMenuItem = {
	id: string;
	/** "Delete customer…": an ellipsis when the item opens a confirm. */
	label: string;
	onSelect?: () => void;
	/** A `<Link>` for entries that navigate, so Cmd/Ctrl-click still works. */
	render?: ReactElement;
	disabledReason?: string | null;
	destructive?: boolean;
};

const ActionButton = ({
	action,
	variant,
}: {
	action: DetailAction;
	variant: "default" | "outline";
}): ReactElement => {
	const reason = action.disabledReason ?? null;
	const pending = action.pending === true;
	const button = (
		<Button
			variant={variant}
			size="sm"
			disabled={reason !== null || pending}
			focusableWhenDisabled
			aria-busy={pending}
			aria-label={
				reason === null
					? action.name
					: disabledActionLabel(action.name ?? action.label, reason)
			}
			onClick={action.onSelect}
		>
			{pending ? (
				<LoaderCircle
					className="domain-spin"
					aria-hidden="true"
					data-icon="inline-start"
				/>
			) : (
				action.icon
			)}
			{action.label}
		</Button>
	);
	if (reason === null) return button;
	// The reason shows on hover and keyboard focus, not only to a screen reader;
	// the disabled button stays focusable to show it.
	return (
		<Tooltip>
			<TooltipTrigger render={button} />
			<TooltipContent>{reasonSentence(reason)}</TooltipContent>
		</Tooltip>
	);
};

const MenuEntry = ({ item }: { item: DetailMenuItem }): ReactElement => {
	const reason = item.disabledReason ?? null;
	return (
		<DropdownMenuItem
			disabled={reason !== null}
			render={item.render}
			onClick={reason === null ? item.onSelect : undefined}
			aria-label={
				reason === null ? undefined : disabledActionLabel(item.label, reason)
			}
		>
			<span className="domain-menu-item">
				<span>{item.label}</span>
				{reason === null ? null : (
					<span className="domain-menu-item__reason">
						{reasonSentence(reason)}
					</span>
				)}
			</span>
		</DropdownMenuItem>
	);
};

/**
 * Secondary outline buttons, at most one filled primary, then a ⋯ menu whose
 * destructive entries sit last behind a separator. Red belongs only to the
 * confirm dialog a destructive entry opens.
 */
export const DetailActions = ({
	primary,
	secondary = [],
	menu = [],
	menuLabel,
}: {
	primary?: DetailAction | undefined;
	secondary?: ReadonlyArray<DetailAction>;
	menu?: ReadonlyArray<DetailMenuItem>;
	/** "More customer actions". */
	menuLabel: string;
}): ReactElement | null => {
	if (primary === undefined && secondary.length === 0 && menu.length === 0)
		return null;
	const items = orderMenuItems(menu);
	return (
		<div className="domain-detail__actions">
			{secondary.map((action) => (
				<ActionButton key={action.id} action={action} variant="outline" />
			))}
			{primary === undefined ? null : (
				<ActionButton action={primary} variant="default" />
			)}
			{items.length === 0 ? null : (
				<DropdownMenu>
					<DropdownMenuTrigger
						render={
							<Button variant="outline" size="icon-sm" aria-label={menuLabel} />
						}
					>
						<Ellipsis aria-hidden="true" />
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end">
						{items.map((item, index) => (
							<Fragment key={item.id}>
								{item.destructive === true &&
								index > 0 &&
								items[index - 1]?.destructive !== true ? (
									<DropdownMenuSeparator />
								) : null}
								<MenuEntry item={item} />
							</Fragment>
						))}
					</DropdownMenuContent>
				</DropdownMenu>
			)}
		</div>
	);
};
```

- [ ] **Step 4: Write `components/json-card.tsx`**

```tsx
import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { useState } from "react";
import type { ReactElement } from "react";

import {
	JSON_COLLAPSED_LINES,
	jsonLineCount,
	jsonText,
} from "../lib/detail-copy";
import { CopyIcon, useCopy } from "../routes/customers/copy";
import { JsonCode } from "./json-code";

export type JsonSection = { label: string; value: unknown };

const JsonBlock = ({
	label,
	text,
	showLabel,
}: {
	label: string;
	text: string;
	showLabel: boolean;
}): ReactElement => {
	const [expanded, setExpanded] = useState(false);
	const [copied, copy] = useCopy();
	const lines = jsonLineCount(text);
	const collapsible = lines > JSON_COLLAPSED_LINES;
	const noun = label.toLowerCase();
	return (
		<section className="domain-json-section" aria-label={label}>
			<div className="domain-json-section__head">
				{showLabel ? (
					<h3 className="domain-json-section__title">{label}</h3>
				) : null}
				<div className="domain-json-section__actions">
					{collapsible ? (
						<Button
							variant="ghost"
							size="xs"
							aria-expanded={expanded}
							onClick={() => setExpanded(!expanded)}
						>
							{expanded ? "Show fewer lines" : `Show all ${lines} lines`}
						</Button>
					) : null}
					{/* As IdChip: a stable name, the icon swap as the visible cue, an always-mounted status. */}
					<Button
						variant="ghost"
						size="xs"
						aria-label={`Copy ${noun}`}
						onClick={() => copy(text)}
					>
						<CopyIcon copied={copied} placement="inline-start" />
						Copy
					</Button>
					<span className="studio-visually-hidden" role="status">
						{copied ? `Copied ${noun}` : ""}
					</span>
				</div>
			</div>
			<pre className="domain-json" data-collapsed={collapsible && !expanded}>
				<JsonCode value={text} />
			</pre>
		</section>
	);
};

/** Raw JSON, always the last card. Empty sections are left out; an empty card is not rendered. */
export const JsonCard = ({
	title,
	sections,
}: {
	title: string;
	sections: ReadonlyArray<JsonSection>;
}): ReactElement | null => {
	const shown = sections.flatMap((section) => {
		const text = jsonText(section.value);
		return text === null ? [] : [{ label: section.label, text }];
	});
	const [only] = shown;
	if (only === undefined) return null;
	const single = shown.length === 1;
	return (
		<Card className="domain-card">
			<h2 className="domain-card__title">{single ? only.label : title}</h2>
			{shown.map((section) => (
				<JsonBlock
					key={section.label}
					label={section.label}
					text={section.text}
					showLabel={!single}
				/>
			))}
		</Card>
	);
};
```

- [ ] **Step 5: Rewrite `components/related-cards.tsx`**

Replace the whole file:

```tsx
import { Badge } from "@senly/ui/badge";
import { Card } from "@senly/ui/card";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/table";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import type { ReactElement, ReactNode, RefObject } from "react";

import { DETAIL_RELATED_LIMIT } from "../../../src/lanes/domain/contract";
import type {
	EventSummary,
	PaymentIntentSummary,
} from "../../../src/lanes/domain/contract";
import { relatedCapNote, relatedCountLabel } from "../lib/detail-copy";
import { formatMoney, shortId, statusTone } from "../lib/domain-format";
import { paymentIntentStatusLabel } from "../routes/payment-intents/format";
import { DeliveryStatusBadge } from "./delivery-columns";
import type { DomainColumn } from "./domain-columns";
import { cellClassName, headerClassName } from "./domain-columns";
import { StatusBadge } from "./status-badge";
import { TimeCell } from "./time-cell";

const COUNT = new Intl.NumberFormat("en-US");

/** While the table is wider than its card, its scroll container is a named, focusable region. */
const useScrollRegion = (
	tableRef: RefObject<HTMLTableElement | null>,
	label: string,
): void => {
	useEffect(() => {
		const table = tableRef.current;
		const container = table?.parentElement;
		if (
			table === null ||
			table === undefined ||
			container === null ||
			container === undefined
		)
			return;
		const sync = (): void => {
			if (container.scrollWidth > container.clientWidth) {
				container.tabIndex = 0;
				container.setAttribute("role", "region");
				container.setAttribute("aria-label", label);
			} else {
				container.removeAttribute("tabindex");
				container.removeAttribute("role");
				container.removeAttribute("aria-label");
			}
		};
		sync();
		const observer = new ResizeObserver(sync);
		observer.observe(container);
		observer.observe(table);
		return () => observer.disconnect();
	}, [tableRef, label]);
};

/** A table set into a detail card, built from the lists' column model. */
export const RelatedTable = <T extends { id: string }>({
	label,
	columns,
	rows,
	stickyLastColumn = false,
}: {
	label: string;
	columns: ReadonlyArray<DomainColumn<T>>;
	rows: ReadonlyArray<T>;
	stickyLastColumn?: boolean;
}): ReactElement => {
	const tableRef = useRef<HTMLTableElement>(null);
	useScrollRegion(tableRef, label);
	return (
		<Table
			ref={tableRef}
			className="domain-related-table"
			density="compact"
			stickyLastColumn={stickyLastColumn}
			aria-label={label}
		>
			<TableHeader>
				<TableRow>
					{columns.map((column) => (
						<TableHead
							key={column.id}
							className={headerClassName(column.kind)}
							data-priority={column.priority}
						>
							{column.hideHeader === true ? (
								<span className="studio-visually-hidden">{column.header}</span>
							) : (
								column.header
							)}
						</TableHead>
					))}
				</TableRow>
			</TableHeader>
			<TableBody>
				{rows.map((row) => (
					<TableRow key={row.id}>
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
				))}
			</TableBody>
		</Table>
	);
};

export type RelatedCardProps<T extends { id: string }> = {
	/** The card's heading and the table's accessible name. */
	title: string;
	columns: ReadonlyArray<DomainColumn<T>>;
	rows: ReadonlyArray<T>;
	/** A whole sentence: "No invoices for this customer yet." */
	empty: string;
	/** The lane's cap; absent for an uncapped list. */
	limit?: number | undefined;
	/** The whole count when the lane knows it. */
	total?: number | null | undefined;
	/** A `<Link>` to the filtered list, shown beside the cap note. */
	viewAll?: ReactElement | undefined;
	/** Trailing head controls: "Add line", "Create price". */
	actions?: ReactNode;
	/** One muted line under the head. */
	summary?: ReactNode;
	/** Under the table: totals, "Show archived". */
	footer?: ReactNode;
	stickyLastColumn?: boolean;
};

/** A detail page's related records: title, count, table, cap note. */
export const RelatedCard = <T extends { id: string }>({
	title,
	columns,
	rows,
	empty,
	limit,
	total,
	viewAll,
	actions,
	summary,
	footer,
	stickyLastColumn = false,
}: RelatedCardProps<T>): ReactElement => {
	const count = { shown: rows.length, limit, total };
	const note = relatedCapNote(count);
	return (
		<Card className="domain-card">
			<div className="domain-related__head">
				<h2 className="domain-card__title">
					{title}
					<Badge variant="secondary">{relatedCountLabel(count)}</Badge>
				</h2>
				{actions === undefined || actions === null ? null : (
					<div className="domain-related__actions">{actions}</div>
				)}
			</div>
			{summary === undefined || summary === null ? null : (
				<p className="domain-related__summary">{summary}</p>
			)}
			{rows.length === 0 ? (
				<p className="domain-related__empty">{empty}</p>
			) : (
				<RelatedTable
					label={title}
					columns={columns}
					rows={rows}
					stickyLastColumn={stickyLastColumn}
				/>
			)}
			{note === null ? null : (
				<p className="domain-related__cap">
					{note}
					{viewAll === undefined ? null : <> · {viewAll}</>}
				</p>
			)}
			{footer}
		</Card>
	);
};

/** What every payment-intent row needs; the customer detail's rows (status as `string`) fit too. */
export type RelatedPaymentIntent = Pick<
	PaymentIntentSummary,
	"id" | "amount" | "currency" | "createdAt"
> & {
	status: string;
	failureMessage?: string | null | undefined;
};

const PAYMENT_INTENT_COLUMNS: ReadonlyArray<
	DomainColumn<RelatedPaymentIntent>
> = [
	{
		id: "id",
		header: "Payment intent",
		kind: "id",
		priority: 1,
		cell: (intent) => (
			<Link
				to="/payment-intents/$id"
				params={{ id: intent.id }}
				className="domain-row-link"
				title={intent.id}
			>
				<span className="domain-row-link__id" translate="no">
					{shortId(intent.id)}
				</span>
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
				title={intent.failureMessage ?? undefined}
			>
				{paymentIntentStatusLabel(intent.status)}
			</StatusBadge>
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
		priority: 2,
		cell: (intent) => <TimeCell iso={intent.createdAt} />,
	},
];

/**
 * A detail page's payment intents. `record` names the page's record in the
 * empty state; `empty` replaces that sentence where "yet" would promise a
 * payment that cannot come.
 */
export const PaymentIntentsCard = ({
	intents,
	record,
	limit = DETAIL_RELATED_LIMIT,
	viewAll,
	empty,
}: {
	intents: ReadonlyArray<RelatedPaymentIntent>;
	record: string;
	limit?: number | undefined;
	viewAll?: ReactElement | undefined;
	empty?: string | undefined;
}): ReactElement => (
	<RelatedCard
		title="Payment intents"
		columns={PAYMENT_INTENT_COLUMNS}
		rows={intents}
		limit={limit}
		viewAll={viewAll}
		empty={empty ?? `No payment intents for this ${record} yet.`}
	/>
);

const TIMELINE_COLUMNS: ReadonlyArray<DomainColumn<EventSummary>> = [
	{
		id: "type",
		header: "Event type",
		kind: "id",
		priority: 1,
		cell: (event) => (
			<Link
				to="/events/$id"
				params={{ id: event.id }}
				className="domain-row-link"
				title={event.id}
			>
				<span className="domain-row-link__id" translate="no">
					{event.type}
				</span>
			</Link>
		),
	},
	{
		id: "delivery",
		header: "Delivery",
		kind: "status",
		priority: 2,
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
		priority: 3,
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
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 1,
		cell: (event) => <TimeCell iso={event.createdAt} />,
	},
];

/** The events that reference a detail page's record, newest first. */
export const TimelineCard = ({
	events,
	record,
	viewAll,
}: {
	events: ReadonlyArray<EventSummary>;
	record: string;
	viewAll?: ReactElement | undefined;
}): ReactElement => (
	<RelatedCard
		title="Timeline"
		columns={TIMELINE_COLUMNS}
		rows={events}
		limit={DETAIL_RELATED_LIMIT}
		viewAll={viewAll}
		empty={`No events reference this ${record} yet.`}
	/>
);
```

- [ ] **Step 6: Write `components/detail-page.tsx`**

```tsx
import { Card } from "@senly/ui/card";
import { Skeleton } from "@senly/ui/skeleton";
import { createLink, useLocation } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { forwardRef, useEffect, useRef } from "react";
import type {
	AnchorHTMLAttributes,
	ReactElement,
	ReactNode,
	RefObject,
} from "react";

import { detailDocumentTitle } from "../lib/detail-copy";
import { useBackToList } from "../routes/customers/back-to-list";
import { IdChip } from "../routes/customers/copy";
import { DomainErrorPanel, isRecordNotFound } from "../routes/customers/errors";
import { FieldGrid } from "./detail-fields";
import { TimeCell } from "./time-cell";

import "../routes/domain.css";

/**
 * Names the tab after the record. The shell sets its path title in a layout
 * effect, which runs before this passive one, so this one wins; `pathname`
 * re-runs it after the shell's on every route change.
 */
export const useDocumentTitle = (
	label: string | null,
	section: string,
	notFound = false,
): void => {
	const { pathname } = useLocation();
	useEffect(() => {
		if (label === null && !notFound) return;
		document.title = detailDocumentTitle({
			label: label ?? "",
			section,
			notFound,
		});
	}, [label, section, notFound, pathname]);
};

const BackAnchor = forwardRef<
	HTMLAnchorElement,
	AnchorHTMLAttributes<HTMLAnchorElement>
>(function BackAnchor({ onClick, children, ...props }, ref) {
	const backToList = useBackToList();
	return (
		<a
			ref={ref}
			{...props}
			className="domain-detail__back"
			onClick={(event) => {
				// Walks history back to the exact filtered list the reader came
				// from; the router's own handler then sees the prevented default.
				backToList(event);
				onClick?.(event);
			}}
		>
			<ArrowLeft size={14} aria-hidden="true" />
			{children}
		</a>
	);
});

/** A detail page's way back to its list, keeping the list's filters. */
export const DetailBackLink = createLink(BackAnchor);

export const DetailStamp = ({
	children,
	title,
}: {
	children: ReactNode;
	title?: string | undefined;
}): ReactElement => (
	<span className="domain-detail__stamp" title={title}>
		{children}
	</span>
);

/** The one creation stamp every header carries. */
export const CreatedStamp = ({ iso }: { iso: string }): ReactElement => (
	<DetailStamp>
		<TimeCell iso={iso} format="date" prefix="Created" />
	</DetailStamp>
);

export type DetailHeaderProps = {
	back: ReactNode;
	title: ReactNode;
	/** `money` sets tabular figures on the headline. */
	kind?: "name" | "money";
	/** The h1's title: a full URL behind a host. */
	titleHint?: string | undefined;
	status?: ReactNode;
	/** A `<DetailActions>`. */
	actions?: ReactNode;
	/** Row-2 items before the id chip, each element with its own `key`; null items are skipped. */
	meta?: ReadonlyArray<ReactNode>;
	id: string;
	/** The chip's accessible name: "Copy invoice id". */
	idLabel: string;
	/** The page owns it so its write dialogs can land focus on the h1. */
	headingRef: RefObject<HTMLHeadingElement | null>;
};

/**
 * The one detail header: h1, status and actions on row 1; meta and the id on
 * row 2. Both rows have a minimum height, so the h1 and the first card sit at
 * the same y on every page.
 */
export const DetailHeader = ({
	back,
	title,
	kind = "name",
	titleHint,
	status,
	actions,
	meta = [],
	id,
	idLabel,
	headingRef,
}: DetailHeaderProps): ReactElement => {
	useEffect(() => {
		// The route change focused `<main>` while the record was still loading;
		// hand the landing on to the heading now it exists.
		if (document.activeElement?.id !== "main") return;
		headingRef.current?.focus({ preventScroll: true });
	}, [headingRef, id]);
	return (
		<div className="domain-detail__header">
			{back}
			<div className="domain-detail__heading">
				<div className="domain-detail__head">
					<div className="domain-detail__title-row">
						<h1
							ref={headingRef}
							tabIndex={-1}
							data-landing=""
							className={
								kind === "money"
									? "domain-detail__title domain-detail__title--money"
									: "domain-detail__title"
							}
							title={titleHint}
						>
							{title}
						</h1>
						{status}
					</div>
					{actions}
				</div>
				<div className="domain-detail__meta">
					{meta.filter(
						(item) => item !== null && item !== undefined && item !== false,
					)}
					<IdChip id={id} label={idLabel} />
				</div>
			</div>
		</div>
	);
};

/** The loaded page's frame; names the tab after the record. */
export const DetailPage = ({
	title,
	section,
	children,
}: {
	title: string;
	section: string;
	children: ReactNode;
}): ReactElement => {
	useDocumentTitle(title, section);
	return <div className="domain-detail">{children}</div>;
};

export type SkeletonCard =
	| { kind: "fields"; title: string; count: number }
	| { kind: "table"; title: string; rows: number }
	| { kind: "json"; title: string };

/** The loading frame mirrors the loaded one, so nothing jumps when the read lands. */
export const DetailSkeleton = ({
	back,
	cards,
}: {
	back: ReactNode;
	cards: ReadonlyArray<SkeletonCard>;
}): ReactElement => (
	<div className="domain-detail" aria-busy="true">
		<div className="domain-detail__header">
			{back}
			<div className="domain-detail__heading" aria-hidden="true">
				<div className="domain-detail__head">
					<Skeleton className="domain-line domain-line--title" />
				</div>
				<div className="domain-detail__meta">
					<Skeleton className="domain-line domain-line--id" />
				</div>
			</div>
		</div>
		{cards.map((card) => (
			<Card className="domain-card" key={card.title} aria-hidden="true">
				<h2 className="domain-card__title">{card.title}</h2>
				{card.kind === "fields" ? (
					<FieldGrid>
						{Array.from({ length: card.count }, (_, slot) => (
							<div className="domain-field" key={`field-${String(slot)}`}>
								<Skeleton className="domain-line domain-line--label" />
								<Skeleton className="domain-line domain-line--email" />
							</div>
						))}
					</FieldGrid>
				) : card.kind === "table" ? (
					<div className="domain-skeleton-rows">
						{Array.from({ length: card.rows }, (_, slot) => (
							<Skeleton
								key={`row-${String(slot)}`}
								className="domain-line domain-line--row"
							/>
						))}
					</div>
				) : (
					<Skeleton className="domain-line domain-line--block" />
				)}
			</Card>
		))}
	</div>
);

/** A failed detail read: the back link, then the error as the page's h1. */
export const DetailError = ({
	back,
	section,
	error,
	onRetry,
}: {
	back: ReactNode;
	section: string;
	error: Error;
	onRetry: () => void;
}): ReactElement => {
	const rootRef = useRef<HTMLDivElement>(null);
	useDocumentTitle(null, section, isRecordNotFound(error));
	useEffect(() => {
		if (document.activeElement?.id !== "main") return;
		rootRef.current
			?.querySelector<HTMLElement>("[data-landing]")
			?.focus({ preventScroll: true });
	}, [error]);
	return (
		<div className="domain-detail" ref={rootRef}>
			<div className="domain-detail__header">{back}</div>
			<DomainErrorPanel
				error={error}
				onRetry={onRetry}
				headingLevel={1}
				showBack={false}
			/>
		</div>
	);
};
```

- [ ] **Step 7: `domain.css`: edit in place**

| Where                                  | Change                                                                                                                    |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `:429-433` `.domain-detail`            | `gap: 14px` → `gap: 24px`                                                                                                 |
| `:458-464` `.domain-detail__head`      | add `min-height: 28px;` (a page without 28px buttons keeps the same row height)                                           |
| `:517-522` `.domain-detail__meta`      | add `min-height: 24px;` (the IdChip's height, so the skeleton row matches)                                                |
| `:618-623` `.domain-card__subtitle`    | body becomes `margin: 16px 0 0; font-size: var(--senly-text-sm); font-weight: 500; color: var(--senly-color-foreground);` |
| `:688-692` `.domain-fields`            | `grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 16px;`                                                |
| `:706-709` `.domain-field__value`      | add `display: block; padding-block: 3px;`                                                                                 |
| `:763-771` `.domain-field__link`       | add `text-decoration: underline; text-decoration-color: var(--senly-color-border); text-underline-offset: 2px;`           |
| `:779-781` `.domain-field__link:hover` | `text-decoration: underline;` → `text-decoration-color: currentColor;`                                                    |

- [ ] **Step 8: `domain.css`: append at the end of the file**

The rules are one per line to keep this plan short; `oxfmt` expands them in Step 9.

```css
/* Detail frame (components/detail-page.tsx). Between groups ≥ 2× the 16px inside a card. */
@media (min-width: 40rem) {
	.domain-detail {
		gap: 32px;
	}
}
/* The back link and the two header rows read as one group. */
.domain-detail__header {
	display: flex;
	flex-direction: column;
	gap: 8px;
	min-width: 0;
}
.domain-detail__title-row {
	display: flex;
	align-items: center;
	gap: 10px;
	flex-wrap: wrap;
	min-width: 0;
}
.domain-detail__title--money {
	font-variant-numeric: tabular-nums;
}
/* A failed payment's reason, first in the meta row under the amount. */
.domain-detail__failure {
	font-size: var(--senly-text-sm);
	color: var(--senly-color-destructive-subtle-foreground);
}

/* Fields (components/detail-fields.tsx). */
.domain-card__title + .domain-card__subtitle {
	margin-block-start: 0;
}
.domain-field--full {
	grid-column: 1 / -1;
}
/* A link keeps its 24px hit area without moving its text off a plain value's line. */
.domain-field__value .domain-field__link {
	margin-block: -3px;
}

/* Related and child tables (components/related-cards.tsx). */
.domain-card .senly-table__container {
	container-type: inline-size;
}
.domain-card .senly-table__container:focus-visible {
	outline: 2px solid var(--senly-color-ring);
	outline-offset: 2px;
}
@container (width < 56rem) {
	.domain-related-table [data-priority="3"] {
		display: none;
	}
}
@container (width < 40rem) {
	.domain-related-table [data-priority="2"] {
		display: none;
	}
}
/* The row's identity reads at full strength; other id cells stay muted. */
.domain-related-table td:first-child .domain-row-link {
	color: var(--senly-color-foreground);
}
.domain-related__head {
	display: flex;
	align-items: center;
	gap: 8px;
	flex-wrap: wrap;
}
.domain-related__actions {
	display: flex;
	align-items: center;
	gap: 8px;
	margin-left: auto;
}
.domain-related__empty,
.domain-related__summary,
.domain-related__cap {
	margin: 0;
	font-size: var(--senly-text-sm);
	color: var(--senly-color-muted-foreground);
	text-wrap: pretty;
	font-variant-numeric: tabular-nums;
}

/* Raw JSON (components/json-card.tsx). The frame only: `.senly-json` owns the face and colours. */
.domain-json-section {
	display: flex;
	flex-direction: column;
	gap: 6px;
	min-width: 0;
}
.domain-json-section + .domain-json-section {
	margin-block-start: 16px;
}
.domain-json-section__head {
	display: flex;
	align-items: center;
	gap: 8px;
	min-height: 24px;
}
.domain-json-section__title {
	margin: 0;
	font-size: var(--senly-text-sm);
	font-weight: 500;
}
.domain-json-section__actions {
	display: flex;
	align-items: center;
	gap: 2px;
	margin-left: auto;
}
.domain-json {
	margin: 0;
	padding: 10px 12px;
	border-radius: var(--senly-radius-control);
	background: var(--senly-color-background);
	font-size: var(--senly-text-sm);
	line-height: 1.45;
	tab-size: 2;
	white-space: pre-wrap;
	overflow-wrap: anywhere;
}
.domain-json[data-collapsed="true"] {
	max-height: calc(12lh + 20px);
	overflow: hidden;
}

/* An invoice's totals: label and amount pairs on the trailing edge. */
.domain-totals {
	display: grid;
	grid-template-columns: auto auto;
	justify-content: end;
	column-gap: 24px;
	row-gap: 6px;
	margin: 0;
	font-variant-numeric: tabular-nums;
}
.domain-totals dt {
	color: var(--senly-color-muted-foreground);
}
.domain-totals dd {
	margin: 0;
	text-align: right;
}
.domain-totals [data-emphasis="true"] {
	font-weight: 600;
	color: var(--senly-color-foreground);
}
.domain-totals [data-rule="true"] {
	padding-top: 6px;
	border-top: 1px solid var(--senly-color-border);
}

/* A ⋯ menu entry with the reason it is unavailable under its label. */
.domain-menu-item {
	display: flex;
	flex-direction: column;
	gap: 2px;
}
.domain-menu-item__reason {
	max-width: 32ch;
	font-size: var(--senly-text-sm);
	color: var(--senly-color-muted-foreground);
	white-space: normal;
}

/* Skeleton slots (DetailSkeleton). */
.domain-skeleton-rows {
	display: flex;
	flex-direction: column;
	gap: 12px;
}
.domain-line--block {
	width: 100%;
	height: 120px;
}
.domain-line--label {
	width: 64px;
}
```

- [ ] **Step 9: Format, then typecheck once Task 1 has landed**

Run `bunx oxfmt packages/studio/ui/src/components/detail-page.tsx packages/studio/ui/src/components/detail-fields.tsx packages/studio/ui/src/components/detail-actions.tsx packages/studio/ui/src/components/json-card.tsx packages/studio/ui/src/components/related-cards.tsx packages/studio/ui/src/components/domain-columns.ts packages/studio/ui/src/routes/domain.css` (your own files only).

Wait for Main's "Task 1 landed". Then run `bun run --cwd packages/studio check-types`.
Expected: no errors in your files. Report errors in other files to Main; there should be none, because the old `PaymentIntentsCard` and `TimelineCard` calls still type.

- [ ] **Step 10: Smoke**

Open INV-1012 and `pi_…4b71` at 1440 and 768. Both still use the old page code, but `PaymentIntentsCard` and `TimelineCard` are the new ones:

- the cards render with count badges;
- `measureDetail().tables[].hidden ≤ 0` at 768 for those two cards;
- the scroll container is not focusable when it fits.

- [ ] **Step 11: Commit (after "index granted")**

```bash
git add packages/studio/ui/src/components/detail-page.tsx packages/studio/ui/src/components/detail-fields.tsx packages/studio/ui/src/components/detail-actions.tsx packages/studio/ui/src/components/json-card.tsx packages/studio/ui/src/components/related-cards.tsx packages/studio/ui/src/components/domain-columns.ts packages/studio/ui/src/routes/domain.css
git commit -m "feat(studio): add one header, field grid, actions menu and related card for detail pages" -m "Thirteen detail pages each built their own header, Field and related table, so the first card moved 30px between pages, field columns drifted card to card and related tables scrolled sideways at 768. These components carry the list column model, priority hiding and a single destructive-last actions menu."
```

---

### Task 3: Lane: subscription plan totals, customer timeline, customer search tokens

**Files:**

- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/src/lanes/domain/contract.ts` (`:565-576` moves; `:339-345`; `:2061-2068`)
- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/src/lanes/domain/read.ts` (`:1518-1587`, `:1621-1682`, `:3131-3192`)
- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/routes/subscriptions/format.ts:55-67`
- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/routes/subscriptions/list.tsx:110-120` (the Amount column)
- Test: `/home/selemondev/Work/senly-wt/details/packages/studio/tests/domain-subscriptions-mapping.test.ts`, `/home/selemondev/Work/senly-wt/details/packages/studio/tests/domain-reads-phase3.test.ts`, `/home/selemondev/Work/senly-wt/details/packages/studio/ui/tests/subscriptions-page.test.ts`, plus the plan assertions in `tests/domain-reads-subscriptions.test.ts`, `domain-subscriptions-contract.test.ts`, `domain-writes-subscriptions.test.ts` and `domain-lane.test.ts`.

**Interfaces:**

- Produces:
  - `SubscriptionPlan` = `{ productName: string; unitAmount: number | null; quantity: number; amount: number | null; itemCount: number; currency: string; interval: string | null; intervalCount: number | null }`;
  - `planOf(items, productNames): SubscriptionPlan | null` (exported from `read.ts`);
  - `customerMatchesTerm(row: Pick<CustomerRow, "email" | "phone_number" | "first_name" | "last_name">, term: string): boolean` (exported from `read.ts`);
  - `CustomerDetail.events: EventSummary[]`;
  - `formatPlanAmount(plan)` formats `plan.amount`;
  - `planAmountTitle(plan: SubscriptionPlan | null): string | undefined`.

- [ ] **Step 1: Write the failing lane tests**

In `tests/domain-subscriptions-mapping.test.ts`:

1. Import `planOf` beside `toSubscriptionSummary`.
2. Change the existing `toEqual` at `:82-88` to:

```ts
expect(summary.plan).toEqual({
	productName: "Growth",
	unitAmount: 2_500,
	quantity: 1,
	amount: 7_500,
	itemCount: 3,
	currency: "KES",
	interval: "MONTH",
	intervalCount: 1,
});
```

3. Add these cases inside a new `describe("planOf", …)`:

```ts
const priced = (
	id: string,
	overrides: Partial<SdkPrice>,
	quantity: number,
	createdAt = CREATED,
): SdkSubscriptionItem => ({
	id,
	price: { ...price(`price_${id}`, "prod_growth"), ...overrides },
	quantity,
	created_at: createdAt,
});

describe("planOf", () => {
	const names = new Map([["prod_growth", "Growth"]]);
	it("charges quantity × unit amount for one item", () => {
		expect(
			planOf([priced("si_a", { unit_amount: 1_200_000 }, 3)], names),
		).toMatchObject({
			amount: 3_600_000,
			quantity: 3,
			unitAmount: 1_200_000,
			itemCount: 1,
		});
	});
	it("sums every item billed in the first item's currency and cadence", () => {
		const plan = planOf(
			[
				priced("si_a", { unit_amount: 150_000 }, 1),
				priced("si_b", { unit_amount: 50_000 }, 2, CREATED + 60),
				priced(
					"si_c",
					{ unit_amount: 999_900, billing_interval: "YEAR" },
					1,
					CREATED + 120,
				),
			],
			names,
		);
		expect(plan).toMatchObject({
			amount: 250_000,
			itemCount: 2,
			interval: "MONTH",
		});
	});
	it("has no amount when a summed price is tiered, and no plan without items", () => {
		const items = [
			priced("si_a", { unit_amount: 150_000 }, 1),
			priced("si_b", { unit_amount: null }, 4, CREATED + 60),
		];
		expect(planOf(items, names)?.amount).toBeNull();
		expect(planOf([], names)).toBeNull();
	});
});
```

4. Add a `describe("customerMatchesTerm", …)` (pure; no database):

```ts
describe("customerMatchesTerm", () => {
	const grace = {
		email: "grace.chebet@acme.test",
		phone_number: "+254700000001",
		first_name: "Grace",
		last_name: "Chebet",
	};
	it("finds a person by their full name across two columns, and needs every word", () => {
		expect(customerMatchesTerm(grace, "Grace Chebet")).toBe(true);
		expect(customerMatchesTerm(grace, "  grace   chebet ")).toBe(true);
		expect(customerMatchesTerm(grace, "Grace Wanjiru")).toBe(false);
	});
	it("matches one word in any column, and a phone with or without +", () => {
		for (const term of ["chebet", "acme.test", "254700000001", "+254700000001"])
			expect(customerMatchesTerm(grace, term)).toBe(true);
	});
});
```

Import `customerMatchesTerm` from `../src/lanes/domain/read`.

- [ ] **Step 2: Run to see them fail**

Run: `bunx vitest run packages/studio/tests/domain-subscriptions-mapping.test.ts`
Expected: FAIL. `planOf` and `customerMatchesTerm` are not exported, and the plan shape differs.

- [ ] **Step 3: Contract**

1. Replace `subscriptionPlanSchema` (`contract.ts:2056-2068`) with:

```ts
/**
 * What a subscription bills each period. `productName`, `unitAmount` and `quantity` are the first item's
 * (`itemsInOrder`); `amount` sums unit amount × quantity over every item whose price shares the first item's
 * currency and cadence, null when any of those prices is tiered; `itemCount` counts the items `amount` sums.
 */
export const subscriptionPlanSchema = z.object({
	productName: z.string(),
	unitAmount: z.number().int().nullable(),
	quantity: z.number().int(),
	amount: z.number().int().nullable(),
	itemCount: z.number().int(),
	currency: z.string(),
	interval: z.string().nullable(),
	intervalCount: z.number().int().nullable(),
});
```

2. Cut `eventSummarySchema` and its type (`:565-576`) and paste them directly above `customerSubscriptionSchema` (`:281`). `customerDetailSchema` reads it, and a `const` read before its declaration throws at import.
3. Add `events: z.array(eventSummarySchema),` to `customerDetailSchema` (`:339-345`), and update its doc comment to "…plus the four related lists and the events that reference the customer, each capped…".

- [ ] **Step 4: `read.ts`**

1. In `SdkSubscriptionRow` (`:3144-3155`), change `Pick<SdkSubscriptionItem, "id" | "created_at">` to `Pick<SdkSubscriptionItem, "id" | "created_at" | "quantity">`.
2. Add above `toSubscriptionSummary` (`:3158`):

```ts
type ItemPrice = SdkSubscriptionRow["items"][number]["price"];

const sameCadence = (a: ItemPrice, b: ItemPrice): boolean =>
	a.currency === b.currency &&
	a.billing_interval === b.billing_interval &&
	(a.billing_interval_count ?? 1) === (b.billing_interval_count ?? 1);

/**
 * What a subscription bills each period: every item sharing the first item's currency and cadence, at its
 * quantity. A tiered price has no unit amount, so one tiered item leaves the total unknown rather than short.
 */
export const planOf = (
	items: SdkSubscriptionRow["items"],
	productNames: ReadonlyMap<string, string>,
): SubscriptionPlan | null => {
	const ordered = itemsInOrder({ items });
	const [first] = ordered;
	if (first === undefined) return null;
	const billed = ordered.filter((item) => sameCadence(item.price, first.price));
	let amount: number | null = 0;
	for (const item of billed) {
		amount =
			amount === null || item.price.unit_amount === null
				? null
				: amount + item.price.unit_amount * item.quantity;
	}
	return {
		productName: productNameOf(first.price, productNames),
		unitAmount: first.price.unit_amount,
		quantity: first.quantity,
		amount,
		itemCount: billed.length,
		currency: first.price.currency,
		interval: first.price.billing_interval,
		intervalCount: first.price.billing_interval_count,
	};
};
```

3. In `toSubscriptionSummary` replace the `const [first] = itemsInOrder(subscription);` line and the `plan:` ternary (`:3168-3183`) with `plan: planOf(subscription.items, productNames),`. Import the `SubscriptionPlan` type from `./contract` if it is not already imported.
4. **Customer search tokens.** Above `searchCustomers` (`:1509`) add:

```ts
/**
 * Whether a customer row matches a typed term: every whitespace-separated word must appear in the email, the
 * phone (a leading `+` ignored), the first name or the last name. "Grace Chebet" spans two columns, which a
 * whole-term match never finds.
 */
export const customerMatchesTerm = (
	row: Pick<CustomerRow, "email" | "phone_number" | "first_name" | "last_name">,
	term: string,
): boolean =>
	term
		.toLowerCase()
		.split(/\s+/)
		.filter((word) => word !== "")
		.every((word) => {
			const phoneWord = word.startsWith("+") ? word.slice(1) : word;
			return (
				includesTerm(row.email, word) ||
				includesTerm(row.phone_number, phoneWord) ||
				includesTerm(row.first_name, word) ||
				includesTerm(row.last_name, word)
			);
		});
```

5. In `searchCustomers`:
   - build the SQL OR-group (`:1529-1538`) from the **first word** of the term: `const [lead = term] = term.trim().split(/\s+/);`, then use `lead` where `term` and `phonePattern` are used today (`phonePattern` becomes `lead.startsWith("+") ? lead.slice(1) : lead`);
   - replace the in-memory test (`:1566-1571`) with `if (customerMatchesTerm(row, term)) {`;
   - delete the now-unused `lowered` and `phoneTerm` locals.
6. **Customer timeline.** In `readCustomerDetail` (`:1643-1681`), add a fifth read to the `Promise.all` and map it:

```ts
			ctx.internalAdapter.listEvents(DETAIL_RELATED_LIMIT, undefined, undefined, { object_type: "customer", object_id: customer.id.slice(CUSTOMER_ID_PREFIX.length) }),
```

Destructure it as `events`, and return `events: events.data.map(toEventSummary)`.

- [ ] **Step 5: Integration case for the customer timeline**

In `tests/domain-reads-phase3.test.ts`:

1. Add one event to the seeded list near `:300`:
   - a new `EVT_CUSTOMER` uuid constant beside the other `EVT*` constants;
   - `type: "customer.updated"`, `objectType: "customer"`, `objectId: ownerId.slice("cus_".length)`;
   - `idempotencyKey: "seed-customer-updated"`;
   - `deliveryCount: 0`, `successful: 0`, `failed: 0`, `lastStatus: null`, `lastDeliveredAt: null`;
   - `createdAt: at(2 * HOUR + 3 * SECOND)`.

   `ownerId` is assigned at `:147`, before the events loop runs; if it is not, move the event insert after it.

2. Add, beside the case at `:774`:

```ts
it("lists the events that reference the customer on its detail", async () => {
	const detail = await readCustomerDetail(ctx, ownerId);
	expect(detail.events.map((event) => event.id)).toEqual([
		`evt_${EVT_CUSTOMER}`,
	]);
	expect(detail.events[0]?.type).toBe("customer.updated");
});
```

3. Run the whole file. Fix every count assertion the extra event changes (events list totals and pages), by changing the expected numbers only.

- [ ] **Step 6: UI formatting**

In `routes/subscriptions/format.ts`, replace `formatPlanAmount` (`:55-67`) with:

```ts
/** "KES 36,000.00 / month": what the subscription bills each period. */
export const formatPlanAmount = (plan: SubscriptionPlan | null): string => {
	if (plan === null) return "—";
	const amount =
		plan.amount === null ? "Tiered" : formatMoney(plan.amount, plan.currency);
	if (plan.interval === null) return amount;
	const lowered = plan.interval.toLowerCase();
	const [one, many] = INTERVAL_NAMES[plan.interval.toUpperCase()] ?? [
		lowered,
		`${lowered}s`,
	];
	const count = plan.intervalCount ?? 1;
	return count === 1 ? `${amount} / ${one}` : `${amount} / ${count} ${many}`;
};

/** How the amount is made up, for its title: "3 × KES 12,000.00", plus the other items it sums. */
export const planAmountTitle = (
	plan: SubscriptionPlan | null,
): string | undefined => {
	if (plan === null || plan.unitAmount === null) return undefined;
	if (plan.quantity <= 1 && plan.itemCount <= 1) return undefined;
	const first = `${plan.quantity} × ${formatMoney(plan.unitAmount, plan.currency)}`;
	const others = plan.itemCount - 1;
	if (others <= 0) return first;
	return others === 1
		? `${first} + 1 more item`
		: `${first} + ${others} more items`;
};
```

In `routes/subscriptions/list.tsx`, give the Amount column (`:110-120`) `title: (row) => planAmountTitle(row.plan),` and import `planAmountTitle`.

- [ ] **Step 7: UI test**

In `ui/tests/subscriptions-page.test.ts`:

1. Change the `plan` fixture (`:249-255`) to add `quantity: 1, amount: 450_000, itemCount: 1`.
2. Import `planAmountTitle`.
3. Add:

```ts
describe("formatPlanAmount with quantity and items", () => {
	it("bills the lane's total, not the first unit price, and names one it cannot price", () => {
		expect(
			formatPlanAmount({
				...plan,
				unitAmount: 1_200_000,
				quantity: 3,
				amount: 3_600_000,
			}),
		).toBe("KES\u00A036,000.00 / month");
		expect(formatPlanAmount({ ...plan, amount: null })).toBe("Tiered / month");
	});
});

describe("planAmountTitle", () => {
	it("explains a quantity and the other items", () => {
		expect(
			planAmountTitle({
				...plan,
				unitAmount: 1_200_000,
				quantity: 3,
				amount: 3_600_000,
			}),
		).toBe("3 × KES\u00A012,000.00");
		expect(planAmountTitle({ ...plan, itemCount: 2, amount: 500_000 })).toBe(
			"1 × KES\u00A04,500.00 + 1 more item",
		);
		expect(planAmountTitle({ ...plan, itemCount: 3, amount: 600_000 })).toBe(
			"1 × KES\u00A04,500.00 + 2 more items",
		);
	});
	it("says nothing for one item at quantity 1", () => {
		expect(planAmountTitle(plan)).toBeUndefined();
		expect(planAmountTitle(null)).toBeUndefined();
	});
});
```

- [ ] **Step 8: Run the scoped tests**

Run: `bunx vitest run packages/studio/tests/domain-subscriptions-mapping.test.ts packages/studio/ui/tests/subscriptions-page.test.ts`
Expected: PASS.

Run: `bunx vitest run packages/studio/tests/domain-reads-phase3.test.ts packages/studio/tests/domain-reads-subscriptions.test.ts packages/studio/tests/domain-subscriptions-contract.test.ts packages/studio/tests/domain-writes-subscriptions.test.ts packages/studio/tests/domain-lane.test.ts`
Expected: PASS, or SKIP with the Docker reason. Fix plan-shape expectations only (add `quantity`, `amount`, `itemCount`).

- [ ] **Step 9: Smoke**

With the fixture running, open:

- `/subscriptions` and the subscription `…0902`: the Amount cell and the header stamp read "KES 36,000.00 / month", and the cell title reads "3 × KES 12,000.00";
- `…0907`: "KES 34,000.00 / month";
- `/meters/<API calls>`: type "Grace Chebet" in the usage customer box and see Grace Chebet offered.

- [ ] **Step 10: Commit (after "index granted")**

```bash
git add packages/studio/src/lanes/domain/contract.ts packages/studio/src/lanes/domain/read.ts packages/studio/tests/domain-subscriptions-mapping.test.ts packages/studio/tests/domain-reads-phase3.test.ts packages/studio/tests/domain-reads-subscriptions.test.ts packages/studio/tests/domain-subscriptions-contract.test.ts packages/studio/tests/domain-writes-subscriptions.test.ts packages/studio/tests/domain-lane.test.ts packages/studio/ui/src/routes/subscriptions/format.ts packages/studio/ui/src/routes/subscriptions/list.tsx packages/studio/ui/tests/subscriptions-page.test.ts
git commit -m "fix(studio): bill subscription amounts at quantity and across items" -m "The plan amount was the first item's unit price, so a quantity-3 subscription invoiced at KES 36,000 read KES 12,000 / month in its list and header. The lane now sums same-cadence items at their quantity, the customer detail carries its timeline, and customer search matches a full name across first and last name."
```

### Wave 1 verification (Main)

- Typecheck and lint once (Global Constraints commands).
- Open INV-1012, `…0902` and `cus_…4245` and confirm the existing pages still render. They do not use the new components yet, but `related-cards.tsx`, the shell and `domain.css` changed under them.
- Confirm on each that focus lands on the h1 or `main`, and that `measureDetail().pageOverflow` is 0 at 320.

---

# Wave 2 (six tasks in parallel)

### Detail page contract (every wave 2 page follows this shape)

```tsx
const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 6 },
	{ kind: "table", title: "Payment intents", rows: 2 },
	{ kind: "table", title: "Timeline", rows: 3 },
];

export const XDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const detail = useX(client, id);
	const heading = useRef<HTMLHeadingElement>(null);
	const back = (
		<DetailBackLink to="/xs" search={initialXsSearch}>
			Xs
		</DetailBackLink>
	);
	if (detail.error !== null) {
		return (
			<DetailError
				back={back}
				section="Xs"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}
	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}
	const { x, events } = detail.data;
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
	return (
		<DetailPage title={x.number} section="Xs">
			<DetailHeader
				back={back}
				headingRef={heading}
				title={formatMoney(x.total, x.currency)}
				kind="money"
				status={<XStatusBadge status={x.status} />}
				meta={[
					<DetailStamp key="number">{x.number}</DetailStamp>,
					<CreatedStamp key="created" iso={x.createdAt} />,
				]}
				id={x.id}
				idLabel="Copy x id"
				actions={
					<DetailActions
						menuLabel="More x actions"
						secondary={[
							{
								id: "edit",
								label: "Edit",
								name: "Edit x",
								disabledReason: readOnly,
								onSelect: () => setEditing(true),
							},
						]}
						menu={[
							{
								id: "delete",
								label: "Delete x…",
								destructive: true,
								disabledReason: readOnly,
								onSelect: () => setRemoving(true),
							},
						]}
					/>
				}
			/>
			<Card className="domain-card">
				<h2 className="domain-card__title">Details</h2>
				<FieldGrid>
					<Field
						label="Collection method"
						value={COLLECTION_METHOD_LABELS[x.collectionMethod]}
					/>
					<Field
						label="Finalized"
						value={timeValue(x.finalizedAt)}
						hideWhenNull
					/>
				</FieldGrid>
			</Card>
			{/* primary child table, related cards (RelatedCard / PaymentIntentsCard) */}
			<TimelineCard
				events={events}
				record="x"
				viewAll={
					<Link
						to="/events"
						search={{
							...initialEventsSearch,
							objectType: "x",
							objectId: physicalId(x.id),
						}}
						className="domain-field__link"
						aria-label="View all timeline events"
					>
						View all
					</Link>
				}
			/>
			<JsonCard
				title="Metadata"
				sections={[{ label: "Metadata", value: x.metadata }]}
			/>
			{/* the page's existing dialogs and sheets, with `landing={heading}` */}
		</DetailPage>
	);
};
```

**Rules for every wave 2 page:**

- **Delete the page's local copies:** `Field`, `StampField`, `ListField`, `TargetField`, the skeleton markup, the back-link JSX, `.domain-card__json` blocks and any hand-rolled status `Badge`.
- **Keep:** hotkeys, palette actions (`useRegisterActions`), write sheets and dialogs, and query hooks.
- **Meta items:** every element in a `meta` array carries its own `key` (oxlint `react/jsx-key`; `DetailHeader` renders the array as is).
- **Dialogs:** every write dialog that took `landing` keeps getting `heading`.
- **Columns:** related column arrays are module-level `const … : ReadonlyArray<DomainColumn<Row>>`, using the exact ids, headers, kinds and priorities in spec §4.
- **Cap and View all:** related lists capped by the lane pass `limit={DETAIL_RELATED_LIMIT}` (`CUSTOMER_DETAIL_RELATED_LIMIT` on customers). They pass `viewAll` only where spec §1.6 lists a target.
- **Run** only your task's scoped test files.
- **Final report:**
  - the `measureDetail()` output at 1440 and 768 for each of your pages and records (named in spec §8.2), in both themes;
  - each of your bugs' §7 checks, verbatim;
  - "Queued CSS requests" (exact selector and values) for Task 10.

---

### Task 4: Customer and subscription detail pages

**Files:**

- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/routes/customers/detail.tsx`
- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/routes/subscriptions/detail.tsx`
- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/routes/subscriptions/write.tsx`
- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/tests/customer-detail-phase3.test.ts`, `/home/selemondev/Work/senly-wt/details/packages/studio/ui/tests/router-phase3.test.ts` (the `relatedTarget` cases only)

**Interfaces:**

- Consumes: wave 1. `CustomerDetail.events`, `planAmountTitle`, `periodEnd`, `cancelsAtPeriodEnd`, `subscriptionActionsFor`, `signedAmount` (`transactions/list.tsx:64`), `InvoiceStatusBadge` (`invoices/detail.tsx:100`), `SubscriptionStatusBadge`, `COLLECTION_METHOD_LABELS` (`invoices/write-form.ts:18`).
- Produces: nothing new for other tasks.

- [ ] **Step 1: Customer page (spec §4.1)**
  - **Back link:** `<DetailBackLink to="/customers" search={initialCustomersSearch}>Customers</DetailBackLink>`. Section "Customers"; title label `customerName(customer)`.
  - **Header:** h1 the name; no status; `meta={[<CreatedStamp iso={customer.createdAt} />]}`; `idLabel="Copy customer id"`.
  - **Actions:** `menuLabel="More customer actions"`.
    - Secondary: `{ id: "edit", label: "Edit", name: "Edit customer", icon: <Pencil size={13} aria-hidden="true" data-icon="inline-start" /> }`.
    - Menu, in order:
      1. `{ id: "database", label: "Open in database", render: <Link to="/database/$table" …the existing params and search at :396-417… /> }`;
      2. `{ id: "checkout", label: "View checkout sessions", render: <Link to="/checkout-sessions" search={{ ...initialCheckoutSessionsSearch, customer: customer.id }} /> }`;
      3. `{ id: "delete", label: "Delete customer…", destructive: true }`.
  - **Details card**, titled "Details":
    - Email: `<a className="domain-field__link" href={`mailto:${email}`}>`;
    - Phone: a `tel:` link;
    - External ID: `mono`.

    No Created field.

  - **Related cards**, in this order, each `limit={CUSTOMER_DETAIL_RELATED_LIMIT}` with `viewAll` → `{list}` with `{ ...initial{List}Search, customer: customer.id }`, `aria-label="View all {plural}"`:

    | Card            | Columns (id · header · kind · P · cell)                                                                                                                                                                                                                                                                                                                                                             |
    | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
    | Subscriptions   | `id` · Subscription · id · 1 · `.domain-row-link` `shortId` to `/subscriptions/$id`; `status` · Status · status · 1 · `SubscriptionStatusBadge`; `periodEnd` · Period end · date · 2 · `periodEnd(row)` → `<TimeCell iso={at} format="date" prefix={prefix} />`, else muted "—"; `collection` · Collection · text · 3 · `COLLECTION_METHOD_LABELS`; `created` · Created · datetime · 3 · `TimeCell` |
    | Invoices        | `number` · Number · id · 1 · link to `/invoices/$id`; `status` · Status · status · 1 · `InvoiceStatusBadge status dueDate`; `total` · Amount · money · 1 · `formatMoney`; `due` · Due · date · 2 · `TimeCell format="date" prefix="Due"` when DRAFT or OPEN with `dueDate`, else muted "—"; `created` · Created · datetime · 3                                                                      |
    | Payment intents | `<PaymentIntentsCard intents={paymentIntents} record="customer" limit={CUSTOMER_DETAIL_RELATED_LIMIT} viewAll={…} />`                                                                                                                                                                                                                                                                               |
    | Transactions    | `id` · Transaction · id · 1 · link; `status` · Status · status · 1 · `TRANSACTION_STATUS_LABELS` + `statusTone`; `amount` · Amount · money · 1 · `signedAmount(row)`; `created` · Created · datetime · 2                                                                                                                                                                                            |

    Empty sentences: "No subscriptions for this customer yet.", "No invoices for this customer yet.", "No transactions for this customer yet."

  - **Timeline:** `TimelineCard events={detail.data.events} record="customer"` with `viewAll` (objectType `"customer"`).
  - **JsonCard:** `title="Metadata" sections={[{ label: "Metadata", value: customer.metadata }]}`.
  - **Delete:**
    - `Field`, `RelatedCard`, `MetadataBlock`, `physicalId` (use the one in `lib/detail-copy`), `AMOUNT_HEADERS`, `RowLink`, `relatedTarget`, `RELATED_TITLES` and the full-frame skeleton;
    - the `relatedTarget` cases in `ui/tests/customer-detail-phase3.test.ts` (delete the file if nothing remains) and in `ui/tests/router-phase3.test.ts` (keep its nav cases).
  - **Skeleton:** fields 3; tables Subscriptions 3, Invoices 3, Payment intents 3, Transactions 3, Timeline 3; json Metadata.

- [ ] **Step 2: Subscription page (spec §4.2)**
  - **Back link and title:** back to "Subscriptions"; title label = the h1 text.
  - **Header:**
    - h1 `{customerName ?? shortId(customerId)} · {plan?.productName ?? shortId(id)}`;
    - status `<SubscriptionStatusBadge status={subscription.status} />`;
    - meta `[<DetailStamp title={planAmountTitle(subscription.plan)}>{formatPlanAmount(subscription.plan)}</DetailStamp>, <CreatedStamp iso={subscription.createdAt} />]`.
  - **Actions:** map `subscriptionActionsFor(status, cancelAtPeriodEnd)` (`menuLabel="More subscription actions"`).
    - `pause` → secondary "Pause";
    - `resume` → secondary "Resume";
    - `keep` → secondary "Keep subscription";
    - `cancel` → menu "Cancel subscription…" (destructive);
    - `cancel_now` → menu "Cancel now…" (destructive).

    Each uses `disabledReason: readOnly ?? offer.disabledReason`. Delete the card-head actions block (`:513-552`) and its `domain-card__head` wrapper.

  - **Details card:** titled "Details", with the fields of spec §4.2 using `Field` and `timeValue`; "Cancels" only when `cancelsAtPeriodEnd(subscription)`.
  - **Items:** `RelatedCard title="Items"` with columns `product` text P1 (link) · `billing` text P3 (`formatBilledCadence`) · `price` money P2 (`formatBilledAmount`, link to the price) · `quantity` "Qty" count P2 · `amount` money P1 (`unitAmount === null ? "Tiered" : formatMoney(unitAmount * quantity, currency)`). Empty sentence: "No items on this subscription yet."
  - **Then:**
    - Seats (`RelatedCard` with the existing columns and its "Showing X of Y" via `total={item.seats.assigned}`);
    - Invoices (`RelatedCard`: number P1, status P1, total money P1, `duePaid` date P2 via `dueOrPaid` with prefix, created datetime P3; no `viewAll`);
    - `PaymentIntentsCard record="subscription"`;
    - `TimelineCard record="subscription"` with `viewAll`.
  - **Skeleton:** fields 4; tables Items 2, Seats 2, Invoices 3, Payment intents 3, Timeline 3.

- [ ] **Step 3: Subscription dialog bugs (`subscriptions/write.tsx`, spec B14–B16)**
  - **B15:** `ActionDialog` (`:70-73`) passes `initialFocus={closeRef}` on `AlertDialogContent` when `destructive`. `closeRef` is a `useRef<HTMLButtonElement>(null)` on the Close button.
  - **B16 (Pause):** the confirm at `:381-383` uses `destructive={invoices !== "draft"}`. Its label is:
    - `"Pause and void invoices"` when `invoices === "void"`;
    - `"Pause and mark uncollectible"` when `"mark_uncollectible"`;
    - otherwise `"Pause subscription"`.

    Use the exact option values defined at `:322-334`.

  - **B16 (Cancel):** the label at `:234` is `now ? "Cancel now" : "Cancel at period end"`.
  - **B14:** find why the first Escape on the Pause `RadioGroup` (`:390-405`) does not close the dialog. Read `packages/ui/src/components/radio-group.tsx` and the dialog's `onKeyDown`. If the radio consumes Escape, add `onKeyDown={(event) => { if (event.key === "Escape") onOpenChange(false); }}` on the `RadioGroup`. If the root cause is in `@senly/ui`, message Main with the exact change instead (that file is not yours).

- [ ] **Step 4: Run the scoped tests**

Run: `bunx vitest run packages/studio/ui/tests/router-phase3.test.ts packages/studio/ui/tests/subscription-actions.test.ts packages/studio/ui/tests/subscriptions-page.test.ts`
Expected: PASS (`customer-detail-phase3.test.ts` too, if it still exists).

- [ ] **Step 5: Drive the app**

Open these at 1440, 1024, 768 and 320 in both themes and record `measureDetail()`:

- Felix `cus_…4245`, Amina `cus_…4240`, Purity `cus_…4263`;
- subscriptions `…0900`, `…0902`, `…0905`, `…0907`.

Run checks B1, B2 (header and `/subscriptions` list), B14, B15 and B16 (open and cancel each dialog; never confirm). At 768 every related `hidden ≤ 0`.

- [ ] **Step 6: Commit (after "index granted")**

```bash
git add packages/studio/ui/src/routes/customers/detail.tsx packages/studio/ui/src/routes/subscriptions/detail.tsx packages/studio/ui/src/routes/subscriptions/write.tsx packages/studio/ui/tests/customer-detail-phase3.test.ts packages/studio/ui/tests/router-phase3.test.ts
git commit -m "feat(studio): move customer and subscription details onto the shared detail layout" -m "Customer Delete was the loudest button on the page, its related tables scrolled sideways at 768, and a canceled subscription still read 'Cancels at period end: Yes'. Subscription actions sat inside the first card, and the Pause and Cancel-now confirms neither warned about void invoices nor started on Close."
```

---

### Task 5: Invoice and checkout session detail pages

**Files:**

- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/routes/invoices/detail.tsx`, `invoices/write.tsx`, `invoices/format.ts`
- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/routes/checkout-sessions/detail.tsx`
- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/components/catalog-pickers.tsx:1017` (B18 only)
- Test: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/tests/invoices-page.test.ts`; `/home/selemondev/Work/senly-wt/details/packages/studio/ui/tests/invoice-status.test.ts` (keep `invoiceBadge` exported, or move its import if it moves)

**Interfaces:**

- Produces (`invoices/format.ts`):
  - `type TotalsRow = { label: string; value: string; emphasis: boolean; rule: boolean }`;
  - `invoiceTotalsRows(invoice: Pick<InvoiceFull, "status" | "subtotal" | "tax" | "discount" | "total" | "amountPaid" | "amountDue" | "currency">): TotalsRow[]`.

- [ ] **Step 1: Write the failing totals test** (append to `ui/tests/invoices-page.test.ts`)

```ts
import { formatMoney } from "../src/lib/domain-format";
import { invoiceTotalsRows } from "../src/routes/invoices/format";

describe("invoiceTotalsRows", () => {
	const base = {
		status: "OPEN" as const,
		subtotal: 1_000_000,
		tax: 160_000,
		discount: 0,
		total: 1_160_000,
		amountPaid: 0,
		amountDue: 1_160_000,
		currency: "KES",
	};
	const shape = (rows: ReturnType<typeof invoiceTotalsRows>) =>
		rows.map((row) => [row.label, row.emphasis, row.rule]);

	it("leaves out zero discount and payments, and stresses what is due", () => {
		expect(shape(invoiceTotalsRows(base))).toEqual([
			["Subtotal", false, false],
			["VAT", false, false],
			["Total", false, true],
			["Amount due", true, false],
		]);
	});
	it("stresses the total once nothing is left to collect", () => {
		const paid = {
			...base,
			status: "PAID" as const,
			amountPaid: 1_160_000,
			amountDue: 0,
		};
		expect(shape(invoiceTotalsRows(paid))).toEqual([
			["Subtotal", false, false],
			["VAT", false, false],
			["Total", true, true],
			["Amount paid", false, false],
		]);
	});
	it("shows a discount as money taken off", () => {
		const rows = invoiceTotalsRows({ ...base, discount: 100_000 });
		expect(rows.find((row) => row.label === "Discount")?.value).toBe(
			`\u2212${formatMoney(100_000, "KES")}`,
		);
	});
});
```

Run: `bunx vitest run packages/studio/ui/tests/invoices-page.test.ts`. Expected: FAIL, `invoiceTotalsRows` is not exported.

- [ ] **Step 2: Implement `invoiceTotalsRows`** (append to `invoices/format.ts`; import `formatMoney` from `../../lib/domain-format` and the `InvoiceFull` type)

```ts
export type TotalsRow = {
	label: string;
	value: string;
	/** The one figure the reader came for: what is due, else the total. */
	emphasis: boolean;
	/** A rule above the row: the total closes the arithmetic above it. */
	rule: boolean;
};

/** An invoice's totals, zero adjustments left out, one row emphasised. */
export const invoiceTotalsRows = (
	invoice: Pick<
		InvoiceFull,
		| "status"
		| "subtotal"
		| "tax"
		| "discount"
		| "total"
		| "amountPaid"
		| "amountDue"
		| "currency"
	>,
): TotalsRow[] => {
	const money = (minor: number): string => formatMoney(minor, invoice.currency);
	const dueShown = showsAmountDue(invoice.status);
	const dueStressed = dueShown && invoice.amountDue > 0;
	const rows: TotalsRow[] = [
		{
			label: "Subtotal",
			value: money(invoice.subtotal),
			emphasis: false,
			rule: false,
		},
		{ label: "VAT", value: money(invoice.tax), emphasis: false, rule: false },
	];
	if (invoice.discount !== 0) {
		rows.push({
			label: "Discount",
			value: `\u2212${money(invoice.discount)}`,
			emphasis: false,
			rule: false,
		});
	}
	rows.push({
		label: "Total",
		value: money(invoice.total),
		emphasis: !dueStressed,
		rule: true,
	});
	if (invoice.amountPaid !== 0) {
		rows.push({
			label: "Amount paid",
			value: money(invoice.amountPaid),
			emphasis: false,
			rule: false,
		});
	}
	if (dueShown) {
		rows.push({
			label: "Amount due",
			value: money(invoice.amountDue),
			emphasis: dueStressed,
			rule: false,
		});
	}
	return rows;
};
```

Run the test: PASS.

- [ ] **Step 3: Invoice page (spec §4.3)**
  - **Back link and title:** back to "Invoices"; title label `invoice.number`.
  - **Header:** h1 `formatMoney(total)` with `kind="money"`; status `InvoiceStatusBadge`; meta `[number, stamp, CreatedStamp]`. `InvoiceDueStamp` (`:149-166`) renders `TimeCell format="date" prefix="Paid"` for PAID with `paidAt`, `prefix="Due"` for DRAFT and OPEN with `dueDate`, and `null` for UNCOLLECTIBLE and VOID (B4, B11).
  - **Actions:** from `invoiceActionsFor`.
    - DRAFT: primary `{ id: "finalize", label: "Finalize invoice", disabledReason: readOnly ?? (offer.disabledReason === null ? null : offer.disabledReason) }`, which opens the finalize confirm. Menu: `{ id: "edit", label: "Edit invoice" }`, then `{ id: "void", label: "Void invoice…", destructive: true }`.
    - OPEN: menu "Void invoice…", "Mark uncollectible…" (both destructive).
    - "Add line" moves to the Lines card's `actions` (DRAFT only).
  - **Finalize confirm (`invoices/write.tsx:723-746`):** add `finalize` to `FINAL_ACTIONS`.
    - Title `` `Finalize ${number}?` ``;
    - body "Its lines and totals lock and it can't return to draft.";
    - confirm "Finalize invoice" with `variant="default"`;
    - its mutation is the page's existing finalize call (`detail.tsx:453-463`), moved into the dialog's submit.

    The palette label at `:496-500` drops its "no dialog" wording and opens the confirm.

  - **Details:** the fields of spec §4.3 with `Field` and `timeValue`. Customer fallback is `shortId` mono (`:183`). Subscription is a `shortId` link with `hideWhenNull` (`:213`). Description has `span="full"`. Lifecycle stamps use `hideWhenNull`. No Created.
  - **Lines:** `RelatedCard title="Lines"` with the column table in spec §4.3. On DRAFT the `actions` column has `hideHeader`, header "Actions", and keeps today's Edit and Remove icon buttons. `stickyLastColumn={status === "DRAFT"}`.

    `footer={<dl className="domain-totals">{invoiceTotalsRows(invoice).map((row) => <Fragment key={row.label}><dt data-emphasis={row.emphasis} data-rule={row.rule}>{row.label}</dt><dd data-emphasis={row.emphasis} data-rule={row.rule}>{row.value}</dd></Fragment>)}</dl>}`.

    Delete `TotalsFooter`. Empty sentence: today's "No lines yet. A draft needs at least one line before it can be finalized."

  - **Then:** `PaymentIntentsCard intents={…} record="invoice"`, with `empty="No payment intents for this invoice."` when the status is PAID, VOID or UNCOLLECTIBLE; `TimelineCard record="invoice"` with `viewAll`; `JsonCard` "Metadata" when the invoice has metadata.
  - **Skeleton:** fields 6; tables Lines 3, Payment intents 2, Timeline 3.

- [ ] **Step 4: Checkout page (spec §4.4)**
  - **Back link and title:** back to "Checkout sessions" (section "Checkout sessions").
  - **Header:** h1 the amount (`kind="money"`).
  - **Status:** `<><CheckoutSessionStatusBadge status={session.status} />{session.pastExpiry ? <StatusBadge tone="warning">Past expiry</StatusBadge> : null}</>`.
  - **Meta:** `[customer name ?? email ?? shortId, CreatedStamp]`.
  - **Menu:** "Expire session…" (destructive, OPEN only) opens the existing `CheckoutSessionExpireDialog`. Delete the card-head switch (`:404-428`).
  - **Details:** Mode, Customer (title = email), Subscription (`hideWhenNull`), Expires/Expired (spec), Completed (`hideWhenNull`), Success path, Cancel path, Checkout link (`span="full"`, mono, with the existing Copy). Status and Amount come out of the fields.
  - **Line items:** `RelatedCard` with columns `product` text P1 (`.domain-field__link` styling, so it is not muted) · `quantity` count P2 · `unit` "Unit amount" money P3 · `amount` money P1.
  - **Payment intent:** `<PaymentIntentsCard intents={session.paymentIntent === null ? [] : [session.paymentIntent]} record="checkout session" />`, always rendered. Delete the 2-field card (`:280-310`).
  - **Then:** `TimelineCard record="checkout session"` with `viewAll` (objectType `"checkout_session"`), and `JsonCard` "Metadata".
  - **Skeleton:** fields 6; tables Line items 2, Payment intents 1, Timeline 3.

- [ ] **Step 5: B18 (`components/catalog-pickers.tsx:1017`)**

Delete `aria-label="Product whose price the line bills"` from the `ComboboxInput`. Confirm the sheet's `FieldLabel` "Price (optional)" is associated with the input (its `htmlFor`/`id`, or `Field` context). If it is not associated, set `aria-labelledby` to the label's id instead.

- [ ] **Step 6: Run the scoped tests**

Run: `bunx vitest run packages/studio/ui/tests/invoices-page.test.ts packages/studio/ui/tests/invoice-status.test.ts packages/studio/ui/tests/invoice-actions.test.ts packages/studio/ui/tests/catalog-pickers.test.ts packages/studio/ui/tests/checkout-sessions-page.test.ts`
Expected: PASS.

- [ ] **Step 7: Drive the app**

Open INV-1012 (draft), INV-1018 (past due), INV-1020 (paid), INV-1015 (void) and INV-1019 (uncollectible), and `cs_…6f4b`, `cs_…6f43`, `cs_…6f46` and `cs_…6f41`. Run `measureDetail()` at four widths and both themes:

- Lines `hidden ≤ 0` at 1024 and 768, with the row actions visible (sticky);
- B4, B5, B11, B18 and B22.

Open and cancel the Finalize, Void and Expire confirms (never confirm). Each shows exactly one destructive (or, for Finalize, default) confirm button.

- [ ] **Step 8: Commit (after "index granted")**

```bash
git add packages/studio/ui/src/routes/invoices/detail.tsx packages/studio/ui/src/routes/invoices/write.tsx packages/studio/ui/src/routes/invoices/format.ts packages/studio/ui/src/routes/checkout-sessions/detail.tsx packages/studio/ui/src/components/catalog-pickers.tsx packages/studio/ui/tests/invoices-page.test.ts packages/studio/ui/tests/invoice-status.test.ts
git commit -m "feat(studio): move invoice and checkout details onto the shared detail layout" -m "Invoice line actions and totals clipped at 1024 and 768, Finalize ran without a confirm although it cannot be undone, and a paid invoice's header dropped its paid date. Checkout sessions repeated status and amount in their fields and hid Past expiry inside a field."
```

---

### Task 6: Payment intent and transaction detail pages

**Files:**

- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/routes/payment-intents/detail.tsx`, `payment-intents/format.ts`
- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/routes/transactions/detail.tsx`
- Test: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/tests/payment-intents-page.test.ts`, `/home/selemondev/Work/senly-wt/details/packages/studio/ui/tests/transactions-page.test.ts` (run only; add no case unless a helper is added)

**Interfaces:**

- Consumes: `ledgerAccountLabel`, `ledgerSourceLabel`, `refundReasonLabel` (Task 1), `signedAmount`, `mpesaFields`, `visibleText` (`payment-intents/format.ts:26`).

- [ ] **Step 1: Payment intent page (spec §4.5)**
  - **Back link and title:** back to "Payment intents".
  - **Header:**
    - h1 `formatMoney(intent.amount, intent.currency)` with `kind="money"`;
    - status `<StatusBadge tone={statusTone(intent.status)} title={intent.failureMessage ?? undefined}>{PAYMENT_INTENT_STATUS_LABELS[intent.status]}</StatusBadge>`;
    - meta: `intent.status === "FAILED" && intent.failureMessage !== null ? <span className="domain-detail__failure">{intent.failureMessage}</span> : null`, then the customer name (`intent.customerName ?? shortId(intent.customerId)`), then `CreatedStamp`.

    No actions.

  - **Details:**
    - Customer: `.domain-field__link` to `/customers/$id`, text the name or mono `shortId`, `title` "name · id";
    - Subscription and Invoice: `shortId` links with `hideWhenNull`;
    - Provider: `providerLabel`;
    - Description;
    - Completed and Canceled: `timeValue`, `hideWhenNull`;
    - Updated;
    - Idempotency key: mono, `hideWhenNull`.

    Then `<FieldGroup title="M-Pesa">` with Phone, Receipt, Checkout request ID, Merchant request ID and Result (mono for the ids). "Provider transaction ID" is added only when `intent.providerTransactionId !== checkoutRequestId`. The three JSON blocks leave this card.

  - **Card order:** Details → Transactions → Refunds → Timeline → Raw data.
  - **Transactions:** `RelatedCard limit={DETAIL_RELATED_LIMIT}`: `id` Transaction id P1 (link) · `status` status P1 · `amount` money P1 `signedAmount(row)` · `created` datetime P2. Empty sentence: "No transactions for this payment intent yet."
  - **Refunds:** `id` Refund id P1 (mono `shortId`, `title` the id, no link) · `amount` money P1 `` `\u2212${formatMoney(amount, currency)}` `` · `reason` Reason text P2 `refundReasonLabel(reason)` · `created` datetime P2. Empty sentence: "No refunds for this payment intent yet."
  - **Timeline:** `TimelineCard record="payment intent"` with `viewAll` (objectType `"payment_intent"`).
  - **Raw data:** `JsonCard title="Raw data" sections={[{ label: "Provider metadata", value: intent.providerMetadata }, { label: "Last error", value: intent.lastError }, { label: "Metadata", value: intent.metadata }]}`.
  - **Skeleton:** fields 8; tables Transactions 1, Refunds 1, Timeline 2; json Raw data.

- [ ] **Step 2: Transaction page (spec §4.6)**
  - **Back link and title:** back to "Transactions".
  - **Header:** h1 `signedAmount(transaction)` with `kind="money"`; status `StatusBadge` with `TRANSACTION_STATUS_LABELS`; meta `[TRANSACTION_TYPE_LABELS[type], CreatedStamp]`.
  - **Details:**
    - Customer: name link, `title` "name · id";
    - Payment intent: `shortId` link;
    - Provider;
    - Reference: mono;
    - Receipt: mono, `hideWhenNull`, read from `transaction.providerMetadata` with the same parsing `payment-intents/format.ts` uses for `provider_receipt_number`, through `visibleText`. Use the key the fixture writes for transactions (`receiptNumber`). If no helper exists, add `transactionReceipt(providerMetadata: unknown): string | null` to `payment-intents/format.ts`, with a test in `payment-intents-page.test.ts` covering a present key, an absent key and a non-string value;
    - Description;
    - Updated.
  - **Ledger card:** `<Card className="domain-card"><h2 className="domain-card__title">Ledger<Badge variant="secondary">{ledger.length}</Badge></h2>…</Card>`. For each entry group:
    - a head `<div className="domain-ledger-group__head"><span className="domain-ledger-group__id" translate="no">Entry group …{entryGroupId.slice(-8)}</span><StatusBadge tone={balanced ? "positive" : "negative"}>{balanced ? "Balanced" : "Unbalanced"}</StatusBadge></div>`;
    - then a `RelatedTable label="Ledger entries"` with columns `account` text P1 (`ledgerAccountLabel`, `title` the raw account) · `debit` money P1 · `credit` money P1 · `source` text P2. The source cell:
      - `payment_intent` → `<Link className="domain-row-link" to="/payment-intents/$id" params={{ id: sourceId }}>Payment intent <span className="domain-row-link__id" translate="no">{shortId(sourceId)}</span></Link>`;
      - otherwise → `{ledgerSourceLabel(sourceType)} <code translate="no">{shortId(sourceId)}</code>`.

    Delete the local `shortId` (`:45`) and the "N entries" count. Empty sentences by status are in spec §4.6.

  - **Raw data:** `JsonCard title="Raw data"` with Provider metadata and Metadata. No Timeline.
  - **Skeleton:** fields 7; table Ledger 2; json Raw data.

- [ ] **Step 3: Run the scoped tests**

Run: `bunx vitest run packages/studio/ui/tests/payment-intents-page.test.ts packages/studio/ui/tests/transactions-page.test.ts`
Expected: PASS.

- [ ] **Step 4: Drive the app**

Open `pi_…4b71`, `pi_…4b74`, `pi_…4b75`, `pi_…4b7b`, `pi_…4b76` and `txn_…cff9`, `txn_…cff1`, `txn_…cff4` at four widths and both themes:

- related `hidden ≤ 0` at 768;
- the Transactions card top on `pi_…4b74` at 1440 is above the 900px fold;
- B6, B19 and B20;
- `.domain-detail__failure` contrast ≥ 4.5 in both themes.

- [ ] **Step 5: Commit (after "index granted")**

```bash
git add packages/studio/ui/src/routes/payment-intents/detail.tsx packages/studio/ui/src/routes/payment-intents/format.ts packages/studio/ui/src/routes/transactions/detail.tsx packages/studio/ui/tests/payment-intents-page.test.ts packages/studio/ui/tests/transactions-page.test.ts
git commit -m "feat(studio): move payment intent and transaction details onto the shared detail layout" -m "A failed payment hid its reason 470px down in raw JSON, its created date and subscription link were never shown, and refunds read as positive money. Ledger rows printed raw account enums with a lowercase balance badge."
```

---

### Task 7: Product and price detail pages

**Files:**

- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/routes/products/detail.tsx`, `products/write.tsx`
- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/routes/prices/detail.tsx`, `prices/write.tsx`
- Test: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/tests/products-page.test.ts`, `/home/selemondev/Work/senly-wt/details/packages/studio/ui/tests/prices-page.test.ts`

**Interfaces:**

- Produces (`products/detail.tsx`): `priceHeadline(price: PriceSummary): string`. `formatPriceAmount` returns `PRICING_MODEL_LABELS` words for TIERED and VOLUME.

- [ ] **Step 1: Write the failing tests** (append to `ui/tests/products-page.test.ts`; `base` is the file's existing PER_UNIT monthly `PriceSummary` fixture of KES 1.00)

```ts
import {
	formatPriceAmount,
	priceHeadline,
} from "../src/routes/products/detail";

describe("formatPriceAmount", () => {
	it("names tiered models with the same words as the Model column", () => {
		expect(
			formatPriceAmount({ ...base, model: "TIERED", unitAmount: null }),
		).toBe("Graduated");
		expect(
			formatPriceAmount({ ...base, model: "VOLUME", unitAmount: null }),
		).toBe("Volume");
	});
});

describe("priceHeadline", () => {
	it("puts the cadence after the amount", () => {
		expect(priceHeadline(base)).toBe("KES\u00a01.00 per unit / month");
		expect(priceHeadline({ ...base, billingIntervalCount: 3 })).toBe(
			"KES\u00a01.00 per unit / 3 months",
		);
		expect(priceHeadline({ ...base, model: "TIERED", unitAmount: null })).toBe(
			"Graduated / month",
		);
	});
	it("is the amount alone for a one-time price", () => {
		expect(
			priceHeadline({
				...base,
				model: "FLAT",
				type: "ONE_TIME",
				billingInterval: null,
				billingIntervalCount: null,
			}),
		).toBe("KES\u00a01.00");
	});
});
```

Run: `bunx vitest run packages/studio/ui/tests/products-page.test.ts`. Expected: FAIL (`priceHeadline` is missing; "Tiered" ≠ "Graduated").

- [ ] **Step 2: Implement**

In `products/detail.tsx`, change `:104-105` to `if (price.model === "TIERED" || price.model === "VOLUME") return PRICING_MODEL_LABELS[price.model];` and add after `formatPriceAmount`:

```ts
/** A price page's headline: "KES 1,500.00 / month"; one-time prices alone. */
export const priceHeadline = (price: PriceSummary): string => {
	const amount = formatPriceAmount(price);
	if (price.type === "ONE_TIME" || price.billingInterval === null) {
		return amount;
	}
	const [one, many] = INTERVAL_NAMES[price.billingInterval];
	const count = price.billingIntervalCount ?? 1;
	return count === 1 ? `${amount} / ${one}` : `${amount} / ${count} ${many}`;
};
```

Run the test: PASS.

- [ ] **Step 3: Product page (spec §4.7)**
  - **Back link and title:** back to "Products".
  - **Header:** h1 the name; status Active (positive) / Archived (neutral) `StatusBadge`; meta `[CreatedStamp]`.
  - **Actions:** secondary Edit. Menu (`menuLabel="More product actions"`):
    1. "Unarchive product" (archived only);
    2. "Archive product…" (active only, destructive);
    3. "Delete product…" (destructive, `disabledReason` = `readOnly ?? (activePrices > 0 ? \`archive its ${activePrices} active price${activePrices === 1 ? "" : "s"} first\` : null)`).

    Delete the red Delete (`:555-567`) and `deleteLabel` once unused.

  - **Details:** the spec §4.7 fields. Shippable and Package dimensions only when `product.type === "good"`. Images and URL use `truncate` with `title`. No Created.
  - **Prices:** `RelatedCard title="Prices"` with `actions` = the "Create price" button (was "Add price"; keep hotkey P), `stickyLastColumn`, and the columns in spec §4.7. The Status cell shows the price status badge, plus `<StatusBadge tone="neutral">Default</StatusBadge>` when `price.id === product.defaultPrice?.id`. Delete the Default column. `footer` = the existing "Show archived (n)" toggle and its archived rows. Queue a CSS request if its 11px leading offset remains (spec P6).
  - **Then:** `TimelineCard record="product"` with `viewAll` (objectType `"product"`), `JsonCard` "Metadata".
  - **`products/write.tsx`:** the Archive confirm button becomes `variant="default"` (reversible), and its body appends "Unarchiving later leaves them inactive."
  - **Skeleton:** fields 8; tables Prices 3, Timeline 3; json Metadata.

- [ ] **Step 4: Price page (spec §4.8)**
  - **Back link and title:** back to "Prices".
  - **Header:**
    - h1 `priceHeadline(price)` with `kind="money"`;
    - status = the price status badge + `<StatusBadge tone="neutral">Default</StatusBadge>` when default (was `variant="outline"`, `:344`);
    - meta `[<Link className="domain-field__link" to="/products/$id" params={{ id: price.productId }}>{product?.name ?? "Deleted product"}</Link>, <CreatedStamp iso={price.createdAt} />, price.archivedAt === null ? null : <DetailStamp><TimeCell iso={price.archivedAt} format="date" prefix="Archived" /></DetailStamp>]`.
  - **Actions:** secondary Edit and Duplicate; menu "Archive price…" (destructive, active only; its confirm stays destructive).
  - **Cards:**
    - when `price.model === "TIERED" || price.model === "VOLUME"`, the Tiers `RelatedCard` comes first, with columns `units` text P1 ("1–100", "1,001 and above") · `unit` "Per unit" money P1 · `flat` "Flat fee" money P2;
    - then Details with the spec §4.8 fields: Usage aggregation and Meter only for `type === "METERED"`, Package only for `model === "PACKAGE"`, no Created;
    - delete the Product card (`:431-468`);
    - then `TimelineCard record="price"` with `viewAll`, then `JsonCard` "Metadata".
  - **`prices/write.tsx:874`:** the sheet title "New price" becomes "Create price".
  - **Skeleton:** fields 6; table Timeline 3; json Metadata.

- [ ] **Step 5: Run the scoped tests**

Run: `bunx vitest run packages/studio/ui/tests/products-page.test.ts packages/studio/ui/tests/prices-page.test.ts packages/studio/ui/tests/price-form.test.ts packages/studio/ui/tests/product-write-form.test.ts`
Expected: PASS.

- [ ] **Step 6: Drive the app**

Open Usage Credits, Onboarding Workshop and Hardware Reader, and prices `…c6c0`, `…c6cc`, `…c6cd`, `…c6ce`, `…c6cf` and `…c6c8`, at four widths and both themes:

- Prices table `hidden ≤ 0` at 768;
- B3 and B12;
- the disabled Delete shows its reason in the menu.

Open and cancel the Archive confirms: the product's is default, the price's is destructive.

- [ ] **Step 7: Commit (after "index granted")**

```bash
git add packages/studio/ui/src/routes/products/detail.tsx packages/studio/ui/src/routes/products/write.tsx packages/studio/ui/src/routes/prices/detail.tsx packages/studio/ui/src/routes/prices/write.tsx packages/studio/ui/tests/products-page.test.ts
git commit -m "feat(studio): move product and price details onto the shared detail layout" -m "A disabled red Delete was the product page's only coloured action and explained itself only to screen readers. A graduated price called itself Tiered in its headline, never said its interval, and showed a usage aggregation it does not have."
```

---

### Task 8: Discount and meter detail pages

**Files:**

- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/routes/discounts/detail.tsx`
- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/routes/meters/detail.tsx`, `meters/write.tsx`
- Test: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/tests/discounts-page.test.ts` (run only; keep `discountExpiry` and `redemptionsLabel` exported)

**Interfaces:**

- Consumes: `useUpdateDiscount(client, id)` (`lib/queries.ts:911`), `discountValueLabel` and `durationLabel` (`discounts/write-form.ts:506,514`), `MeterStatusBadge` (`meters/detail.tsx:64`), `meterAggregation` (`meters/list.tsx`).

- [ ] **Step 1: Discount page (spec §4.9)**
  - **Back link and title:** back to "Discounts".
  - **Header:** h1 the code; status `DiscountStateBadge`; meta `[`${discountValueLabel(discount)} off · ${durationLabel(discount)}`, CreatedStamp]`.
  - **Actions:**
    - Secondary Edit.
    - Secondary `{ id: "active", label: discount.active ? "Deactivate" : "Activate", name: `${discount.active ? "Deactivate" : "Activate"} ${discount.code}`, pending: update.isPending, onSelect: () => update.mutate({ active: !discount.active }, { onSuccess: () => toast({ title: discount.active ? "Discount deactivated" : "Discount activated", description: discount.code }) }) }`, where `update = useUpdateDiscount(client, discount.id)`.
    - Menu "Delete discount…" (destructive).

    Delete the red Delete (`:344-354`).

  - **Details:** titled "Details" (was "Terms"), with three `FieldGroup`s:
    - "Discount": Value, Type, Duration, Minimum spend, Maximum discount;
    - "Availability": Starts, Expires, Redemptions, Per-customer limit, First-time only;
    - "About": Name, Description, Updated.

    `TargetField` becomes `Field` with a `.domain-field__list` value.

  - **Applies to:** a `Card` with `FieldGrid` (auto-fill tracks now align with Details).
  - **Redemptions:** `RelatedCard total={discount.timesRedeemed} limit={DETAIL_RELATED_LIMIT}` with columns `customer` text P1 (`shortId` link to `/customers/$id`) · `redeemed` datetime P2 · `discounted` money P1. Delete the old footnote (`:480-484`); the cap note replaces it. Empty sentence: "No one has redeemed this discount yet."
  - **Then:** `TimelineCard record="discount"` with `viewAll`, `JsonCard` "Metadata".
  - **Skeleton:** fields 13, fields "Applies to" 3; tables Redemptions 3, Timeline 3.

- [ ] **Step 2: Meter page (spec §4.10)**
  - **Back link and title:** back to "Meters" (section "Meters").
  - **Header:** h1 the name; status `MeterStatusBadge`; meta `[<DetailStamp><code translate="no">{meter.eventName}</code></DetailStamp>, CreatedStamp]`.
  - **Actions:** secondary Rename; when inactive, secondary "Reactivate"; when active, menu "Retire meter…" (destructive).
  - **`meters/write.tsx`:** the Retire confirm button is `variant="default"`. Its body is "It stops accepting new usage events, so the {n} price{s} that bill on it stop accruing. You can reactivate it later.", where `n` = the active prices on the meter, passed in as a prop.
  - **Details** (was "Meter"): Slug, Event name, Aggregation (`meterAggregation`), Filter (`hideWhenNull`), Updated. No Status, no Created.
  - **Order:** Details → Prices on this meter → Recent events → Usage for a customer.
  - **Prices on this meter:** `price` money P1 (link, `formatPriceAmount`) · `product` text P1 (link) · `billing` text P2 · `model` text P3 · `status` status P2.
  - **Recent events:** `limit={DETAIL_RELATED_LIMIT}`, `viewAll` = the existing "View all {event} events" link. Columns `customer` text P1 (`CustomerCell`, external id in its title) · `properties` text P3 (clip, title) · `timestamp` datetime P1.
  - **B13 (UI half):** when the customer box's text no longer equals the picked customer's label, reset the usage view to `pick-customer` so the Measured, Credited and Billable figures disappear. Find the view state in `meters/detail.tsx`'s usage card.
  - **Skeleton:** fields 5; tables Prices 2, Recent events 3; fields "Usage for a customer" 3.

- [ ] **Step 3: Run the scoped tests**

Run: `bunx vitest run packages/studio/ui/tests/discounts-page.test.ts packages/studio/ui/tests/meters-page.test.ts packages/studio/ui/tests/meter-write-form.test.ts`
Expected: PASS.

- [ ] **Step 4: Drive the app**

Open LAUNCH100, SUMMER, WELCOME20, API calls and SMS sent at four widths and both themes:

- `fieldTracks` of Applies to ⊆ Details;
- B13 (lane half from Task 3);
- Recent events `hidden ≤ 0` at 768.

Do not press Deactivate on the fixture. Report it as "not exercised (write)", unless Main allows a write and re-activation.

- [ ] **Step 5: Commit (after "index granted")**

```bash
git add packages/studio/ui/src/routes/discounts/detail.tsx packages/studio/ui/src/routes/meters/detail.tsx packages/studio/ui/src/routes/meters/write.tsx
git commit -m "feat(studio): move discount and meter details onto the shared detail layout" -m "Deleting a discount was the most prominent action while switching it off was buried in Edit. Meters kept their status in the body and the usage tool ahead of the records it summarises."
```

---

### Task 9: Event, webhook endpoint and webhook delivery detail pages

**Files:**

- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/routes/events/detail.tsx`
- Create: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/routes/events/format.ts`
- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/routes/webhooks/detail.tsx`
- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/routes/webhook-deliveries/detail.tsx`
- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/shell/nav.ts:181-187`
- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/router.tsx:348-349` (comment only)
- Test: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/tests/events-page.test.ts`, `/home/selemondev/Work/senly-wt/details/packages/studio/ui/tests/nav-title.test.ts`

**Interfaces:**

- Produces: `deliveryAttemptsSummary(event: Pick<EventSummary, "deliveryCount" | "successfulDeliveries" | "failedDeliveries">): string | null` (`events/format.ts`).

- [ ] **Step 1: Write the failing tests**

Append to `ui/tests/events-page.test.ts`:

```ts
import { deliveryAttemptsSummary } from "../src/routes/events/format";

describe("deliveryAttemptsSummary", () => {
	it("counts attempts, not delivery rows", () => {
		expect(
			deliveryAttemptsSummary({
				deliveryCount: 5,
				successfulDeliveries: 0,
				failedDeliveries: 5,
			}),
		).toBe("5 attempts · 0 succeeded · 5 failed");
	});
	it("says one attempt in the singular", () => {
		expect(
			deliveryAttemptsSummary({
				deliveryCount: 1,
				successfulDeliveries: 1,
				failedDeliveries: 0,
			}),
		).toBe("1 attempt · 1 succeeded · 0 failed");
	});
	it("has nothing to say before the first attempt", () => {
		expect(
			deliveryAttemptsSummary({
				deliveryCount: 0,
				successfulDeliveries: 0,
				failedDeliveries: 0,
			}),
		).toBeNull();
	});
});
```

Append to `ui/tests/nav-title.test.ts` (import `activeNavTo` from `../src/shell/nav` if it is not imported):

```ts
describe("delivery pages in the rail", () => {
	it("light Webhooks on a delivery", () => {
		expect(activeNavTo("/webhook-deliveries/whd_0199a0a0")).toBe("/webhooks");
	});
});
```

Run: `bunx vitest run packages/studio/ui/tests/events-page.test.ts packages/studio/ui/tests/nav-title.test.ts`. Expected: FAIL (the module is missing; `activeNavTo` returns `undefined`).

- [ ] **Step 2: Implement**

`routes/events/format.ts`:

```ts
import type { EventSummary } from "../../../../src/lanes/domain/contract";

const COUNT = new Intl.NumberFormat("en-US");

/**
 * The event's delivery counters, named as attempts: the row count beside it
 * counts deliveries, and the two must not read as the same number.
 */
export const deliveryAttemptsSummary = (
	event: Pick<
		EventSummary,
		"deliveryCount" | "successfulDeliveries" | "failedDeliveries"
	>,
): string | null => {
	if (event.deliveryCount === 0) return null;
	const attempts = `${COUNT.format(event.deliveryCount)} ${event.deliveryCount === 1 ? "attempt" : "attempts"}`;
	return `${attempts} · ${COUNT.format(event.successfulDeliveries)} succeeded · ${COUNT.format(event.failedDeliveries)} failed`;
};
```

`shell/nav.ts`: add `alsoOwns: ["/webhook-deliveries"],` to the `webhooks` item. `router.tsx:348-349`: replace the comment with `// A delivery's own page; the Deliveries tab on /webhooks lists them.`

Run the tests: PASS. Also run the whole of `nav-title.test.ts` and `router-phase3.test.ts`: the `pageTitle` case at `nav-title.test.ts:34` must still pass. A path an item also owns falls through to its own section name.

- [ ] **Step 3: Event page (spec §4.11)**
  - **Back link and title:** back to "Events" (section "Events"); title label `event.type`.
  - **Header:** h1 the type; status `event.lastDeliveryStatus === null ? null : <DeliveryStatusBadge status={event.lastDeliveryStatus} />`; meta `[CreatedStamp]`.
  - **Details:** Object (`span="full"`: the sans object type, then the `objectRoute` link with the mono public id), API version, Idempotency key, Request ID (label was "Request id"), Last delivered (`timeValue`, `hideWhenNull`).
  - **Deliveries:** `RelatedCard title="Deliveries"` with `columns={deliveryColumns("event")}`, `rows={deliveries}`, `summary={deliveryAttemptsSummary(event) ?? undefined}`, `empty="No deliveries for this event yet."`. Delete the counter grid (`:175-194`).
  - **Payload:** `JsonCard title="Payload" sections={[{ label: "Payload", value: event.data }]}`, last.
  - **Skeleton:** fields 5; table Deliveries 2; json Payload.

- [ ] **Step 4: Webhook endpoint page (spec §4.12)**
  - **Back link and title:** `<DetailBackLink to="/webhooks" search={{ ...initialWebhooksSearch, view: "endpoints" }}>Webhook endpoints</DetailBackLink>`; section "Webhook endpoints"; title label `hostOf(url)`.
  - **Header:** h1 `hostOf(url)` with `titleHint={endpoint.url}`; status `<StatusBadge tone={endpoint.isActive ? "positive" : "neutral"}>{endpoint.isActive ? "Active" : "Inactive"}</StatusBadge>`; meta `[CreatedStamp]`. No actions.
  - **Details:**
    - URL: `span="full"`, mono;
    - Description;
    - Event shape: `sentenceCase(shape)`;
    - API version: mono;
    - Updated;
    - Enabled events: `span="full"`, chips, "All events" when the list is empty.
  - **Deliveries:** `RelatedCard title="Deliveries"` with `columns={deliveryColumns("endpoint")}`. `footer` = today's Newer/Older controls, rendered only when `canNewer || canOlder`.
  - **Then:** `JsonCard` "Metadata".
  - **Skeleton:** fields 6; table Deliveries 5; json Metadata.

- [ ] **Step 5: Webhook delivery page (spec §4.13)**
  - **Back link and title:** `<DetailBackLink to="/webhooks" search={{ ...initialWebhooksSearch, view: "deliveries" }}>Deliveries</DetailBackLink>`; section "Deliveries"; title label = the h1.
  - **Header:**
    - visible h1 `delivery.eventType ?? "Webhook delivery"` (delete the visually hidden h1 at `:210-212`);
    - status `<DeliveryStatusBadge status={delivery.status} />`;
    - meta `[delivery.statusCode === null ? null : <StatusBadge tone={responseCodeTone(delivery.statusCode)}>{delivery.statusCode}</StatusBadge>, <DetailStamp>to {hostOf(delivery.url)}</DetailStamp>, <CreatedStamp iso={delivery.createdAt} />, delivery.deliveredAt === null ? null : <DetailStamp><TimeCell iso={delivery.deliveredAt} prefix="Delivered" /></DetailStamp>]`.
  - **Actions:** `secondary={delivery.status === "FAILED" || delivery.status === "RETRYING" ? [{ id: "retry", label: "Retry delivery", disabledReason: readOnly, pending: retry.isPending, onSelect: () => setRetrying(true) }] : []}`, which opens the existing confirm.

    The success toast description uses `deliveryStatusLabel(summary.status)` (`:127-128`).

  - **Details:**
    - Attempts, Trigger;
    - Duration: `formatDuration(responseTimeMs)`;
    - Next automatic retry and Delivered: `hideWhenNull`;
    - Event: link text `eventType ?? shortId(eventId)`, mono, `title` = the id;
    - Endpoint: link text `hostOf(url)`, `title` = the id;
    - URL: `span="full"`, mono;
    - Error: `span="full"`, `hideWhenNull`; it was outside the grid at `:269`.
  - **Request headers:** a `RelatedCard title="Request headers"` with rows `Object.entries(headers).map(([name, value]) => ({ id: name, name, value }))` and columns `name` "Header" id P1 · `value` "Value" id P1 (the `className` adds wrapping if needed, queued for CSS). Empty sentence: "No headers were recorded for this delivery."
  - **Raw data:** `JsonCard title="Raw data" sections={[{ label: "Payload", value: delivery.payload }, { label: "Response body", value: delivery.responseBody }]}`.
  - **Skeleton:** fields 8; table Request headers 4; json Raw data.

- [ ] **Step 6: Run the scoped tests**

Run: `bunx vitest run packages/studio/ui/tests/events-page.test.ts packages/studio/ui/tests/nav-title.test.ts packages/studio/ui/tests/webhooks-page.test.ts packages/studio/ui/tests/delivery-columns.test.ts`
Expected: PASS.

- [ ] **Step 7: Drive the app**

Open `evt_…122c`, `evt_…1231`, `evt_01a0…b182`, `we_…5440`, `we_…5443` and `whd_…96ac`, `whd_…96b1`, `whd_…96ae`, `whd_…96ad` at four widths and both themes:

- B7, B8, B9, B10 and B21;
- the rail item is lit on a delivery;
- `aria-busy` while loading on all three pages (throttle the lane request).

Open and cancel the Retry confirm.

- [ ] **Step 8: Commit (after "index granted")**

```bash
git add packages/studio/ui/src/routes/events/detail.tsx packages/studio/ui/src/routes/events/format.ts packages/studio/ui/src/routes/webhooks/detail.tsx packages/studio/ui/src/routes/webhook-deliveries/detail.tsx packages/studio/ui/src/shell/nav.ts packages/studio/ui/src/router.tsx packages/studio/ui/tests/events-page.test.ts packages/studio/ui/tests/nav-title.test.ts
git commit -m "feat(studio): move event, endpoint and delivery details onto the shared detail layout" -m "A delivery page had no visible heading, offered Retry on pending and succeeded deliveries, and its back link dropped the reader on the endpoints tab without their filters. The event page's delivery counters contradicted its own row count."
```

### Wave 2 verification (Main)

Typecheck and lint once, then collect every task's "Queued CSS requests" for Task 10.

---

# Wave 3

### Task 10: CSS cleanup and queued requests

**Files:**

- Modify: `/home/selemondev/Work/senly-wt/details/packages/studio/ui/src/routes/domain.css`
- Modify: any file Main assigns from the queued requests

- [ ] **Step 1: Apply the queued CSS requests**

Apply each wave 2 request verbatim, unless it overrides a component's colour, border, radius, padding, font or shadow (interface-craft §1). Report those back to Main instead.

- [ ] **Step 2: Delete selectors with no remaining user**

For each selector below:

1. `grep` it across `packages/studio/ui/src` (TSX and TS, excluding `domain.css`);
2. delete its rules only when nothing uses it.

Candidates:

- `.domain-panel`, `.domain-panel__head`, `.domain-panel__title`, `.domain-panel__skeleton`, `.domain-panel__empty`;
- `.domain-panel .senly-table__container` (`:259`);
- `.domain-metadata`, `.domain-metadata__head`, `.domain-metadata__actions`, `.domain-metadata__json`;
- `.domain-card__json`, `.domain-card__json .senly-json`;
- `.domain-detail__skeleton`, `.domain-detail__amount` (and its `:focus` pair), `.domain-card__head`;
- `.domain-field > .domain-field__link`, `.domain-ledger-group__count`;
- `.events-detail__type`, `.webhook-endpoint__host` (wherever they are defined);
- `.domain-line--email` (keep it if the skeleton still uses it).

List each deletion, with its zero-hit grep, in the report.

- [ ] **Step 3: Verify**

Open one page per wave 2 task at 1440 and 320 in both themes. Confirm with `measureDetail()` that `firstCardTop`, `groupGaps` and `tables[].hidden` are unchanged from the wave 2 reports.

- [ ] **Step 4: Commit (after "index granted")**

```bash
git add packages/studio/ui/src/routes/domain.css
git commit -m "refactor(studio): drop detail styles the shared layout replaced" -m "The per-page panels, metadata blocks and header variants have no users left."
```

### Task 11: Acceptance pass (read-only)

Main dispatches this as parallel verification subagents, one per page group. They never edit; each reports to Main.

- [ ] **Step 1: Criteria 1–12**

Run spec §8 criteria 1–12 on the records named there, at 320, 768, 1024 and 1440, light and dark, with the Measurement kit. Report every number verbatim. Specifically:

- **Criterion 1:** `firstCardTop` and `h1Top` per page at 1440, both themes, in one table. The spread must be ≤ 2px (±1).
- **Criterion 2:** every `tables[].hidden` at 768 and 1024.
- **Criterion 3:** `redOutsideDialogs` with the ⋯ menu open on every page that has one.
- **Criterion 5:** `fieldTracks` per page.
- **Criterion 7:** contrast for each listed element in both themes.
- **Criterion 8:** `title` and `active` after a list-row click on each of the 13 pages, and the bad-id check on `/customers/cus_doesnotexist`.
- **Criterion 11:** each bug B1–B22 check from spec §7, verbatim, with B17 marked "not verified" unless a read-only connector is available.
- **Criterion 12:** a keyboard walk on customers, INV-1012, Usage Credits and `whd_…96ac`.

- [ ] **Step 2: Report**

Report passes, failures (with `file:line`) and "not verified" items to Main. Main fixes failures through the owning task's files.

---

## Self-review

- **Spec coverage:** §1 → Tasks 1–2; §2 → Task 2 plus page wiring in Tasks 4–9 (confirm variants in 4, 5, 7, 8); §3 → Task 3; §4.1–4.2 → 4; §4.3–4.4 → 5; §4.5–4.6 → 6; §4.7–4.8 → 7; §4.9–4.10 → 8; §4.11–4.13 → 9; §5 copy → 4–9; §8 → 11.
- **Bugs:** B1→4, B2→3, B3→7, B4→5, B5→2 and 4–9 (`timeValue`), B6→6, B7–B10→9, B11→5, B12→7, B13→3 and 8, B14–B16→4, B17→2, B18→5, B19–B20→6, B21→9, B22→5.

- **Placeholder scan:** none of "TBD", "TODO", "implement later" or "similar to Task" appear. Every code step shows its code. The page tasks are prose by design and cite the spec's exact column tables and copy.
- **Type consistency:**
  - `RelatedCardProps.viewAll` is `ReactElement | undefined` everywhere, and `limit`/`total` match `RelatedCount`;
  - `DetailAction.disabledReason` is `string | null` from `READ_ONLY_REASON`;
  - `SubscriptionPlan` gains `quantity`, `amount` and `itemCount`, which Task 3's `planOf`, `formatPlanAmount` and `planAmountTitle` and Task 4's header all use;
  - `CustomerDetail.events` comes from Task 3 and is consumed in Task 4;
  - `DomainErrorPanel({ headingLevel, showBack })` and `isRecordNotFound` come from Task 1 and are consumed by Task 2's `DetailError`.
