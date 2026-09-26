# Studio Invoices Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Studio lists, shows and authors invoices (drafts, line items, finalize, void, mark uncollectible), with the SDK recalculating draft totals on every line write.

**Architecture:** Four PRs to `dev`. (A) The SDK recalculates totals and records line events. (B) The fixture seeds line items. (C) The Studio domain lane reads through `internalAdapter` and writes through `senly.$api.invoices` / `invoiceItems`. (D) The Studio UI adds the pages, sheets and nav.

**Tech Stack:** TypeScript, Bun, vitest (Postgres in Docker for integration suites), zod 4, the Senly SDK internal adapter, React + TanStack Router/Query in `packages/studio/ui`, oxlint + oxfmt.

**Spec:** `docs/superpowers/specs/2026-09-26-studio-invoices-phase5-design.md`

## Global Constraints

- No Pay: Studio never calls `invoices.pay` (it sends an M-Pesa STK push).
- VAT: a line with a price gets `floor((amount − discount_amount) × product.tax / 100)`; a free-text line gets 0.
- Invoice totals: `subtotal = Σ amount`, `tax = Σ tax_amount`, `discount = Σ discount_amount`, `total = subtotal + tax − discount`, `amount_due = total − amount_paid`.
- Money is KES minor units. SDK timestamps are unix seconds; the Studio wire uses ISO strings. Line ids are `il_<n>`.
- Lane op names: `invoices.list|get|create|update|finalize|void|mark_uncollectible`, `invoice_lines.create|update|delete`.
- Lane routes under `/api/studio/domain`: `GET|POST /invoices`, `GET|PUT /invoices/:id`, `POST /invoices/:id/finalize|void|mark_uncollectible`, `POST /invoices/:id/lines`, `PUT|DELETE /invoices/:id/lines/:lineId`.
- Lane error codes: `unknown_invoice` (404), `unknown_invoice_line` (404), `invoice_not_draft` (409), `invoice_has_no_lines` (400), `invoice_status_changed` (409).
- Writes are journaled and refused in read-only mode.
- UI is verified by driving the running Studio (bounding boxes, verbatim copy, both themes, a server-side probe after each write), never by a new browser test suite.
- Commits: conventional subject saying what changed, 1-3 sentence body saying why, no mention of plans, specs, tasks or reviews. Run `bunx oxfmt <files>` before committing; husky runs `oxlint` and `oxfmt --check`.
- Pushing, opening PRs and merging need the user's go-ahead in the executing session.

## Execution order

```mermaid
flowchart LR
  A[PR A: SDK totals] --> C3[C3/C4 Docker cases]
  B[PR B: fixture lines] --> C6[C6 live smoke]
  C1[C1-C2 contract, mappers] --> C3
  C3 --> C5[C5 routes] --> C6
  C6 --> D[PR D: pages]
```

- A, B and C1-C2 start in parallel on their own branches.
- C3 and C4's Docker-gated cases need A merged; C6's live smoke needs B merged.
- D1-D2 (pure client and form logic) can start once C1 lands; D3-D5 need C merged.

---

## PR A: SDK — invoice line totals, line events, `days_until_due`

**Branch:** `fix/sdk-invoice-line-totals` (from the latest `origin/dev`).

**Contract deviations:** none. Every name the contract fixes is kept.

**Contract additions** (PR C already agreed to them over hub):

- A line create, or a line update that sets `price_id`, with a price that does not exist answers `ApiError` `PRICE_NOT_FOUND`, status 404, message `Price '<price_id>' not found`. Before this PR it was a raw foreign-key error and a 500.
- `days_until_due` on update sets `due_date = invoice.created_at + days`. That is the same anchor `createInvoice` uses, so `due_date − created_at` reads back as the days.

**Files:**

- Modify: `packages/senly/src/db/adapters/internal-adapter.ts`
  - `requireDraftInvoice` :1878-1887
  - `EventDataMap[INVOICE_ITEM_DELETED]` :425-427
  - `updateInvoice` :5903-5931
  - `createInvoiceItem` :6187-6202, `updateInvoiceItem` :6212-6256, `deleteInvoiceItem` :6258-6270
- Modify: `packages/senly/src/api/routes/invoice-items/index.ts`
  - imports :1-27, `mapInvoiceItemError` :35-43
  - create handler :63-75, update handler :129-145, delete handler :165-174
- Create: `packages/senly/tests/api/routes/invoices/draft-invoice.integration.test.ts` (vitest, real Postgres through `@/test-support/pg-harness`, Docker-gated)
- Modify: `packages/senly/tests/api/routes/invoice-items/index.test.ts` (the `context()` helper :39-46)
- Modify: `docs/superpowers/specs/2026-09-26-studio-invoices-phase5-design.md` (append an As-built block)

**Produces** (what PRs B, C and D rely on):

- The public signatures and return shapes of `$api.invoiceItems.{create,update,delete}` and `internalAdapter.{createInvoiceItem,updateInvoiceItem,deleteInvoiceItem}` do not change.
- **Totals after every line write.** Once `$api.invoiceItems.create`, `.update` or `.delete` returns, `$api.invoices.retrieve` and `internalAdapter.findInvoiceById` return totals recalculated from all the invoice's lines:
  - `subtotal = Σ amount`, `tax = Σ tax_amount`, `discount = Σ discount_amount`
  - `total = subtotal + tax − discount`
  - `amount_due = total − amount_paid`
- **Line VAT:**
  - price-linked line: `tax_amount = floor((amount − discount_amount) × product.tax / 100)`, multiplied before dividing
  - line without a price: `tax_amount = 0`
  - PR B's fixture lines must satisfy this.
- **Line errors:**
  - non-draft invoice: `INVOICE_NOT_DRAFT` 409
  - missing line, or a missing invoice on create: `INVOICE_ITEM_NOT_FOUND` 404
  - missing price: `PRICE_NOT_FOUND` 404
- **Event rows:**
  - types: `invoice_item.created`, `invoice_item.updated`, `invoice_item.deleted`
  - `object_type` is `"invoice_item"`; `object_id` is the line's bare number, e.g. `"41"` for `il_41`
  - `invoice_item.updated` data is `{ invoice_item, previous_attributes }`. `previous_attributes` is diffed from the stored line, so it includes the recalculated `amount` and `tax_amount`.
- **Audit rows:** `object_type` `"invoice_item"`, actions `CREATE`, `UPDATE` and `DELETE`, `actor_type` `API`.
- **Runtime events** after commit: `invoice_item.created`, `invoice_item.updated`, `invoice_item.deleted`.
- **`$api.invoices.update`** with `{ days_until_due }` sets `due_date` when the resulting collection method is `SEND_INVOICE`. The `collection_method` in the same request wins over the stored one. For `CHARGE_AUTOMATICALLY`, `days_until_due` is ignored, as `createInvoice` ignores it.
- **Note for PR C:** the `lines[]` embedded in an invoice response come from `invoiceEmbeddedLineItemResponse` (internal-adapter.ts:804-820) and have no `tax_amount` or `discount_amount`. `internalAdapter.findInvoiceItemsByInvoice(invoiceId)` returns `lineItemResponse` rows (:784-802), which have both.

**Order:**

- A1, then A2, then A3, one executor.
- A1 and A2 both edit `internal-adapter.ts`, and all three tasks add to the same test file, so no two tasks run in parallel.
- Line numbers below are from `dev` before A1. After each task, re-read the symbol before you edit it.

**Commands (from the worktree root):**

- Test file: `cd packages/senly && bunx vitest run --config ../../vitest.config.ts tests/api/routes/invoices/draft-invoice.integration.test.ts`
  - Docker must be running.
  - The suite reports `skipped` when Docker is unavailable, and a skipped suite is not a pass.
- Types:
  - `cd packages/senly && bun run check-types`
  - `bunx tsc -p tsconfig.vitest.json --noEmit` (vitest does not type-check)
- Lint: `bunx oxlint packages/senly` must exit 0.
- Format: `bunx oxfmt <changed files>` before every commit.

---

### Task A1: Recalculate draft totals on every line write

**Files:**

- Modify: `packages/senly/src/db/adapters/internal-adapter.ts:1878-1887` (replace `requireDraftInvoice`), `:6187-6270` (the three item methods)
- Modify: `packages/senly/src/api/routes/invoice-items/index.ts:35-43` (`mapInvoiceItemError`)
- Test: `packages/senly/tests/api/routes/invoices/draft-invoice.integration.test.ts` (create)

**Interfaces:**

- Consumes:
  - `update`, `findOne`, `findMany`, `create`, `remove` (internal-adapter.ts:1667-1676)
  - `runWithTransaction(adapter, fn)`, which reuses an outer transaction when one is open (`src/context/transaction.ts:86-91`)
  - `lineItemResponse` (:784)
  - `ApiError`, `addPrefix`, `InvoiceStatus`, `DbInvoice`, `Where`, all already imported in the adapter
- Produces (closure-private helpers inside `createInternalAdapter`; nothing new is exported):
  - `lockDraftInvoice(invoiceId: string): Promise<DbInvoice>`
  - `lockInvoiceLine(itemId: string): Promise<{ invoice: DbInvoice; line: DbInvoiceLineItem }>`
  - `lineTaxAmount(priceId: string | null | undefined, taxableAmount: number): Promise<number>`
  - `recalculateInvoiceTotals(invoice: DbInvoice): Promise<void>`
- The test file's harness (`invoke`, `expectApiError`, `seedDraft`, `seedPrice`, `createLine`, `updateLine`, `deleteLine`, `totalsOf`, `emittedEvents`) is reused by A2 and A3.

- [ ] **Step 1: Write the failing tests.** Create `packages/senly/tests/api/routes/invoices/draft-invoice.integration.test.ts`. Its harness mirrors `tests/api/routes/agents/index.test.ts:56-144`: a real Postgres container, the real `internalAdapter`, and route handlers called directly.

```ts
import { ApiError, EndpointError } from "@senly/errors";
import { CollectionMethod, Currency, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	createInvoiceItem,
	deleteInvoiceItem,
	updateInvoiceItem,
} from "@/core/api/routes/invoice-items/index";
import type {
	InvoiceItemDeleteResponse,
	InvoiceItemsResponse,
} from "@/core/schemas";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

type DirectEndpoint = (input: Record<string, unknown>) => Promise<unknown>;

const expectApiError = async (operation: () => Promise<unknown>) => {
	try {
		await operation();
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		expect(cause).toBeInstanceOf(ApiError);
		return cause as ApiError;
	}
	throw new Error("Expected ApiError");
};

describe.skipIf(skip !== null)("draft invoices (real PostgreSQL)", () => {
	let kit: TestDatabase;
	let context: PaymentContext;
	const emittedEvents: Array<{ type?: string }> = [];

	beforeAll(async () => {
		kit = await createTestDatabase();
		context = {
			options: { version: "2026-08-27" },
			version: "2026-08-27",
			appName: "test",
			baseURL: "https://merchant.example.com",
			tunnelURL: "",
			adapter: kit.adapter,
			internalAdapter: kit.internalAdapter,
			runtimeEvents: {
				emit: <T>(value: T) => {
					emittedEvents.push(value as { type?: string });
					return value;
				},
			},
			requestId: "draft-invoice-test",
			plugins: [],
			pluginEvents: {},
			logger: {
				debug: () => {},
				info: () => {},
				warn: () => {},
				error: () => {},
			},
		} as unknown as PaymentContext;
	}, 120_000);

	afterAll(async () => {
		await kit?.teardown();
	});

	const invoke = async <T>(
		endpoint: unknown,
		input: {
			method: "POST" | "PUT" | "DELETE";
			body?: Record<string, unknown>;
			params?: Record<string, string>;
		},
	): Promise<T> => {
		// Better Call's concrete endpoint type is erased by the endpoint tree;
		// direct calls restore only its call shape.
		const response = (await (endpoint as DirectEndpoint)({
			...input,
			context,
			request: new Request("https://merchant.example.com", {
				method: input.method,
			}),
			asResponse: true,
		})) as Response;
		return (await response.json()) as T;
	};

	let seq = 0;
	const seedDraft = async (
		terms: {
			collection_method?: CollectionMethod;
			days_until_due?: number;
		} = {},
	) => {
		seq += 1;
		const customer = await kit.internalAdapter.createCustomer({
			email: `draft-${Date.now()}-${seq}@example.com`,
			first_name: "Wanjiru",
			phone_number: "+254700000000",
		});
		return kit.internalAdapter.createInvoice({
			customer_id: customer.id,
			collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
			...terms,
		});
	};

	const seedPrice = async (vatRate: number, unitAmount: number) => {
		seq += 1;
		const product = await kit.internalAdapter.createProduct(
			productCreateRequestSchema.parse({
				name: `Line product ${Date.now()}-${seq}`,
				type: Product.SERVICE,
				tax: vatRate,
			}),
		);
		return kit.internalAdapter.createPrice(
			priceCreateSchema.parse({
				product_id: product.id,
				unit_amount: unitAmount,
				currency: Currency.KES,
				type: Price.ONE_TIME,
			}),
		);
	};

	const createLine = (body: Record<string, unknown>) =>
		invoke<InvoiceItemsResponse>(createInvoiceItem(rateLimiters), {
			method: "POST",
			body,
		});
	const updateLine = (id: string, body: Record<string, unknown>) =>
		invoke<InvoiceItemsResponse>(updateInvoiceItem(rateLimiters), {
			method: "PUT",
			params: { id },
			body,
		});
	const deleteLine = (id: string) =>
		invoke<InvoiceItemDeleteResponse>(deleteInvoiceItem(rateLimiters), {
			method: "DELETE",
			params: { id },
		});

	const totalsOf = async (invoiceId: string) => {
		const invoice = await kit.internalAdapter.findInvoiceById(invoiceId);
		if (!invoice) throw new Error(`invoice ${invoiceId} is gone`);
		const { subtotal, tax, discount, total, amount_due } = invoice;
		return { subtotal, tax, discount, total, amount_due };
	};

	test("taxes a price-linked line at its product's VAT rate, rounding down", async () => {
		const invoice = await seedDraft();
		const price = await seedPrice(16, 999);

		const line = await createLine({
			invoice_id: invoice.id,
			price_id: price.id,
			description: "Seats",
			quantity: 3,
			unit_amount: 999,
		});

		// 2_997 × 16 / 100 = 479.52
		expect(line).toMatchObject({
			price_id: price.id,
			amount: 2_997,
			tax_amount: 479,
		});
		expect(await totalsOf(invoice.id)).toEqual({
			subtotal: 2_997,
			tax: 479,
			discount: 0,
			total: 3_476,
			amount_due: 3_476,
		});
	});

	test("adds a free-text line to the totals without VAT", async () => {
		const invoice = await seedDraft();
		const price = await seedPrice(16, 1_000);
		await createLine({
			invoice_id: invoice.id,
			price_id: price.id,
			description: "Seats",
			quantity: 1,
			unit_amount: 1_000,
		});

		const freeText = await createLine({
			invoice_id: invoice.id,
			description: "Setup fee",
			quantity: 2,
			unit_amount: 2_500,
		});

		expect(freeText).toMatchObject({
			price_id: null,
			amount: 5_000,
			tax_amount: 0,
		});
		expect(await totalsOf(invoice.id)).toEqual({
			subtotal: 6_000,
			tax: 160,
			discount: 0,
			total: 6_160,
			amount_due: 6_160,
		});
	});

	test("re-prices and re-taxes a line when its quantity changes", async () => {
		const invoice = await seedDraft();
		const price = await seedPrice(16, 1_000);
		const line = await createLine({
			invoice_id: invoice.id,
			price_id: price.id,
			description: "Seats",
			quantity: 1,
			unit_amount: 1_000,
		});

		const updated = await updateLine(line.id, { quantity: 4 });

		expect(updated).toMatchObject({
			quantity: 4,
			amount: 4_000,
			tax_amount: 640,
		});
		expect(await totalsOf(invoice.id)).toEqual({
			subtotal: 4_000,
			tax: 640,
			discount: 0,
			total: 4_640,
			amount_due: 4_640,
		});
	});

	test("re-taxes a line when its price changes and drops VAT when the price is cleared", async () => {
		const invoice = await seedDraft();
		const standard = await seedPrice(16, 1_000);
		const reduced = await seedPrice(8, 1_000);
		const line = await createLine({
			invoice_id: invoice.id,
			price_id: standard.id,
			description: "Seats",
			quantity: 1,
			unit_amount: 1_000,
		});

		const repriced = await updateLine(line.id, { price_id: reduced.id });
		expect(repriced.tax_amount).toBe(80);
		expect((await totalsOf(invoice.id)).tax).toBe(80);

		const cleared = await updateLine(line.id, { price_id: null });
		expect(cleared).toMatchObject({
			price_id: null,
			amount: 1_000,
			tax_amount: 0,
		});
		expect(await totalsOf(invoice.id)).toEqual({
			subtotal: 1_000,
			tax: 0,
			discount: 0,
			total: 1_000,
			amount_due: 1_000,
		});
	});

	test("takes a deleted line out of the totals", async () => {
		const invoice = await seedDraft();
		const price = await seedPrice(16, 1_000);
		const taxed = await createLine({
			invoice_id: invoice.id,
			price_id: price.id,
			description: "Seats",
			quantity: 1,
			unit_amount: 1_000,
		});
		await createLine({
			invoice_id: invoice.id,
			description: "Setup fee",
			quantity: 1,
			unit_amount: 500,
		});

		const deleted = await deleteLine(taxed.id);

		expect(deleted).toEqual({
			id: taxed.id,
			object: "invoice_item",
			deleted: true,
		});
		expect(await totalsOf(invoice.id)).toEqual({
			subtotal: 500,
			tax: 0,
			discount: 0,
			total: 500,
			amount_due: 500,
		});
	});

	test("refuses line writes on an open invoice and leaves its totals alone", async () => {
		const invoice = await seedDraft();
		const price = await seedPrice(16, 1_000);
		const line = await createLine({
			invoice_id: invoice.id,
			price_id: price.id,
			description: "Seats",
			quantity: 1,
			unit_amount: 1_000,
		});
		await kit.internalAdapter.finalizeInvoice(invoice.id);
		const before = await totalsOf(invoice.id);
		expect(before.total).toBe(1_160);

		for (const write of [
			() =>
				createLine({
					invoice_id: invoice.id,
					description: "Late fee",
					quantity: 1,
					unit_amount: 700,
				}),
			() => updateLine(line.id, { quantity: 5 }),
			() => deleteLine(line.id),
		]) {
			const error = await expectApiError(write);
			expect(error.errorCode).toBe("INVOICE_NOT_DRAFT");
			expect(Number(error.statusCode)).toBe(409);
		}

		expect(await totalsOf(invoice.id)).toEqual(before);
		expect(
			await kit.internalAdapter.findInvoiceItemById(line.id),
		).toMatchObject({ quantity: 1, amount: 1_000, tax_amount: 160 });
	});

	test("rejects a line whose price does not exist", async () => {
		const invoice = await seedDraft();

		const error = await expectApiError(() =>
			createLine({
				invoice_id: invoice.id,
				price_id: `price_${crypto.randomUUID()}`,
				description: "Seats",
				quantity: 1,
				unit_amount: 1_000,
			}),
		);

		expect(error.errorCode).toBe("PRICE_NOT_FOUND");
		expect(Number(error.statusCode)).toBe(404);
		expect(
			await kit.internalAdapter.findInvoiceItemsByInvoice(invoice.id),
		).toEqual([]);
		expect((await totalsOf(invoice.id)).total).toBe(0);
	});
});
```

- [ ] **Step 2: Run the tests and confirm they fail.**

Run: `cd packages/senly && bunx vitest run --config ../../vitest.config.ts tests/api/routes/invoices/draft-invoice.integration.test.ts`

Expected: FAIL, 6 of 7 tests.

- `taxes a price-linked line…` fails at the first `toMatchObject`: it receives `tax_amount: 0`, not `479`.
- The totals tests receive `subtotal: 0`.
- `rejects a line whose price does not exist` fails without an `ApiError` carrying `PRICE_NOT_FOUND`. Today the insert hits the `invoice_line_items_price_id_prices_id_fk_2` foreign key and a raw database error comes back.
- `refuses line writes on an open invoice…` already passes: the draft guard exists today, and this test keeps it working.

- [ ] **Step 3: Replace the draft guard with the lock, VAT and recalculation helpers.** In `internal-adapter.ts`, replace `requireDraftInvoice` (:1878-1887) with:

```ts
// findMany caps unbounded reads at 100 rows, so line sums walk in batches.
const INVOICE_LINE_BATCH = 100;

// Every line write bumps its invoice row first. The bump only takes the row
// lock, so line writes and finalize on one invoice serialize, and the totals
// are summed from lines no other transaction is changing.
const lockDraftInvoice = async (invoiceId: string): Promise<DbInvoice> => {
	await update("invoices", [{ field: "id", value: invoiceId }], {
		updated_at: new Date(),
	});
	const invoice = await findOne("invoices", [
		{ field: "id", value: invoiceId },
	]);
	if (!invoice) throw new Error(`Invoice ${invoiceId} not found`);
	if (invoice.status !== InvoiceStatus.DRAFT) {
		throw new Error(`Invoice ${invoiceId} is not a draft`);
	}
	return invoice;
};

// The first read only finds which invoice to lock. The line is read again
// under that lock, because another writer may have changed or removed it.
const lockInvoiceLine = async (
	itemId: string,
): Promise<{ invoice: DbInvoice; line: DbInvoiceLineItem }> => {
	const where: Where[] = [{ field: "id", value: itemId }];
	const unlocked = await findOne("invoice_line_items", where);
	if (!unlocked) throw new Error(`Invoice line item ${itemId} not found`);
	const invoice = await lockDraftInvoice(unlocked.invoice_id);
	const line = await findOne("invoice_line_items", where);
	if (!line) throw new Error(`Invoice line item ${itemId} not found`);
	return { invoice, line };
};

// The subscription invoice rule (the product's VAT rate on the amount after
// discount), multiplied before dividing so integer rates stay exact.
const lineTaxAmount = async (
	priceId: string | null | undefined,
	taxableAmount: number,
): Promise<number> => {
	if (!priceId) return 0;
	const price = await findOne("prices", [{ field: "id", value: priceId }]);
	if (!price) {
		throw new ApiError(
			`Price '${addPrefix("prices", priceId)}' not found`,
			"PRICE_NOT_FOUND",
			404,
		);
	}
	const product = await findOne("products", [
		{ field: "id", value: price.product_id },
	]);
	const rate = product?.tax ?? 0;
	return rate > 0 ? Math.floor((taxableAmount * rate) / 100) : 0;
};

const recalculateInvoiceTotals = async (invoice: DbInvoice): Promise<void> => {
	let subtotal = 0;
	let tax = 0;
	let discount = 0;
	for (let offset = 0; ; offset += INVOICE_LINE_BATCH) {
		const lines = await findMany(
			"invoice_line_items",
			[{ field: "invoice_id", value: invoice.id }],
			{
				limit: INVOICE_LINE_BATCH,
				offset,
				sortBy: { field: "id", direction: "asc" },
			},
		);
		for (const line of lines) {
			subtotal += line.amount;
			tax += line.tax_amount;
			discount += line.discount_amount;
		}
		if (lines.length < INVOICE_LINE_BATCH) break;
	}
	const total = subtotal + tax - discount;
	await update("invoices", [{ field: "id", value: invoice.id }], {
		subtotal,
		tax,
		discount,
		total,
		amount_due: total - invoice.amount_paid,
	});
};
```

- [ ] **Step 4: Rewrite the three item methods.** Replace `createInvoiceItem` (:6187-6202), `updateInvoiceItem` (:6212-6256) and `deleteInvoiceItem` (:6258-6270) with the code below. `findInvoiceItemById` (:6204-6210) stays between create and update, unchanged.
  - The old line-row lock in `updateInvoiceItem` and its comment (:6218-6227) go away. The invoice lock now serializes every line write on the invoice.
  - `stripWhereIds` already turns `il_41` into `41` in where-clauses (`src/db/utils/index.ts:115-133`), so the `normalizedItemId` local is no longer needed.
  - A line's `amount` and `tax_amount` are recomputed only when quantity, unit amount or price change. Metered subscription lines store `amount` 0 whatever their quantity (:3954-3955), so a description-only edit must leave their money alone.

```ts
		createInvoiceItem: async (item: InvoiceItemCreateRequest) =>
			runWithTransaction(adapter, async () => {
				const invoice = await lockDraftInvoice(item.invoice_id);
				const amount = item.quantity * item.unit_amount;
				const result = await create("invoice_line_items", {
					invoice_id: item.invoice_id,
					description: item.description,
					quantity: item.quantity,
					unit_amount: item.unit_amount,
					amount,
					tax_amount: await lineTaxAmount(item.price_id, amount),
					currency: item.currency,
					price_id: item.price_id,
					period_start: item.invoice_period_start,
					period_end: item.invoice_period_end,
					metadata: item.metadata ?? {},
				});
				await recalculateInvoiceTotals(invoice);
				return lineItemResponse(result);
			}),
```

```ts
		updateInvoiceItem: async (
			itemId: string,
			data: InvoiceItemUpdateRequest,
		) =>
			runWithTransaction(adapter, async () => {
				const { invoice, line: existing } = await lockInvoiceLine(itemId);

				const amountChanged =
					data.quantity !== undefined || data.unit_amount !== undefined;
				const amount = amountChanged
					? (data.quantity ?? existing.quantity) *
						(data.unit_amount ?? existing.unit_amount)
					: existing.amount;
				const priceId =
					data.price_id !== undefined ? data.price_id : existing.price_id;
				const retax = amountChanged || data.price_id !== undefined;

				const result = await update(
					"invoice_line_items",
					[{ field: "id", value: itemId }],
					{
						description: data.description,
						quantity: data.quantity,
						unit_amount: data.unit_amount,
						price_id: data.price_id,
						currency: data.currency,
						period_start: data.invoice_period_start,
						period_end: data.invoice_period_end,
						metadata: data.metadata,
						...(amountChanged ? { amount } : {}),
						...(retax
							? {
									tax_amount: await lineTaxAmount(
										priceId,
										amount - existing.discount_amount,
									),
								}
							: {}),
					},
				);
				if (!result) throw new Error(`Invoice line item ${itemId} not found`);
				await recalculateInvoiceTotals(invoice);
				return lineItemResponse(result);
			}),
```

```ts
		deleteInvoiceItem: async (itemId: string) =>
			runWithTransaction(adapter, async () => {
				const { invoice } = await lockInvoiceLine(itemId);
				await remove("invoice_line_items", [{ field: "id", value: itemId }]);
				await recalculateInvoiceTotals(invoice);
				return {
					id: addPrefix("invoice_line_items", itemId),
					object: "invoice_item" as const,
					deleted: true as const,
				};
			}),
```

- [ ] **Step 5: Let the route pass `ApiError`s through.** In `routes/invoice-items/index.ts`, replace `mapInvoiceItemError` (:35-43). Without this change, its `"not found"` substring match would turn `PRICE_NOT_FOUND` into `INVOICE_ITEM_NOT_FOUND`.

```ts
const mapInvoiceItemError = (cause: unknown): never => {
	if (cause instanceof ApiError) throw cause;
	if (cause instanceof Error && cause.message.includes("not found")) {
		throw new ApiError(cause.message, "INVOICE_ITEM_NOT_FOUND", 404);
	}
	if (cause instanceof Error && cause.message.includes("not a draft")) {
		throw new ApiError(cause.message, "INVOICE_NOT_DRAFT", 409);
	}
	throw cause;
};
```

- [ ] **Step 6: Run the tests and confirm they pass.**

Run: `cd packages/senly && bunx vitest run --config ../../vitest.config.ts tests/api/routes/invoices/draft-invoice.integration.test.ts`
Expected: `Tests  7 passed (7)`, 0 skipped.

Then run the existing unit test, which A1 must not break: `cd packages/senly && bunx vitest run --config ../../vitest.config.ts tests/api/routes/invoice-items/index.test.ts`
Expected: `Tests  3 passed (3)`.

Then run `cd packages/senly && bun run check-types` and `bunx tsc -p tsconfig.vitest.json --noEmit`. Expected: both exit 0.

- [ ] **Step 7: Format, lint, commit.**

```bash
bunx oxfmt packages/senly/src/db/adapters/internal-adapter.ts packages/senly/src/api/routes/invoice-items/index.ts packages/senly/tests/api/routes/invoices/draft-invoice.integration.test.ts
bunx oxlint packages/senly
git add packages/senly/src/db/adapters/internal-adapter.ts packages/senly/src/api/routes/invoice-items/index.ts packages/senly/tests/api/routes/invoices/draft-invoice.integration.test.ts
git commit -m "fix(core): recalculate draft invoice totals on every line write" -m "Line writes touched only the line row, so an invoice built through the API finalized with amount_due 0. Each write now locks the invoice, checks it is a draft and re-sums it from its lines, taxing price-linked lines at their product's VAT rate."
```

---

### Task A2: Keep `days_until_due` on invoice update

**Files:**

- Modify: `packages/senly/src/db/adapters/internal-adapter.ts` (`updateInvoice`, :5903-5931 before A1; re-read it first)
- Test: `packages/senly/tests/api/routes/invoices/draft-invoice.integration.test.ts` (add one test)

**Interfaces:**

- Consumes:
  - A1's harness: `invoke`, `seedDraft`
  - `addDaysToDate(from: Date, days: number): Date` and `CollectionMethod`, both already in the adapter (:1661)
  - the `updateInvoice` route (`src/api/routes/invoices/index.ts:661-945`), which already forwards `days_until_due` to the adapter (:866-872)
- Produces: `internalAdapter.updateInvoice(id, { days_until_due, collection_method? })` sets `due_date = created_at + days` when the resulting collection method is `SEND_INVOICE`. The signature does not change.

- [ ] **Step 1: Write the failing test.** Add these imports to the test file:

```ts
import { updateInvoice } from "@/core/api/routes/invoices/index";
import type { InvoiceResponse } from "@/core/schemas";
```

Append this test inside the `describe` block:

```ts
test("update turns days_until_due into a due date counted from creation", async () => {
	const DAY = 24 * 60 * 60;
	const sendInvoice = await seedDraft({
		collection_method: CollectionMethod.SEND_INVOICE,
		days_until_due: 30,
	});

	const shortened = await invoke<InvoiceResponse>(updateInvoice(rateLimiters), {
		method: "PUT",
		params: { id: sendInvoice.id },
		body: { days_until_due: 7 },
	});
	expect(shortened.due_date).toBe(sendInvoice.created_at + 7 * DAY);

	const autoInvoice = await seedDraft();
	expect(autoInvoice.due_date).toBeNull();
	const switched = await invoke<InvoiceResponse>(updateInvoice(rateLimiters), {
		method: "PUT",
		params: { id: autoInvoice.id },
		body: {
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 14,
		},
	});
	expect(switched.collection_method).toBe(CollectionMethod.SEND_INVOICE);
	expect(switched.due_date).toBe(autoInvoice.created_at + 14 * DAY);
});
```

- [ ] **Step 2: Run the test and confirm it fails.**

Run: `cd packages/senly && bunx vitest run --config ../../vitest.config.ts tests/api/routes/invoices/draft-invoice.integration.test.ts -t "days_until_due"`
Expected: FAIL at the first `toBe`. It receives `created_at + 30 days`, because `updateInvoice` drops `days_until_due`.

- [ ] **Step 3: Implement.** In `updateInvoice`, replace the destructure and its comment (:5915-5917) and the `update` call (:5918-5928) with the code below. The old comment ("`days_until_due` belongs to subscriptions…") is wrong now, so remove it.

```ts
const { days_until_due, ...rest } = data;
let dueDate: Date | undefined;
if (days_until_due !== undefined) {
	const existing = await findOne("invoices", [
		{ field: "id", value: invoiceId },
	]);
	if (!existing) throw new Error(`Invoice ${invoiceId} not found`);
	// Anchored to created_at as createInvoice does, so due_date − created_at
	// reads back as the days. Only SEND_INVOICE invoices carry a due date.
	const collectionMethod = data.collection_method ?? existing.collection_method;
	if (collectionMethod === CollectionMethod.SEND_INVOICE) {
		dueDate = addDaysToDate(existing.created_at, days_until_due);
	}
}
const result = await update("invoices", [{ field: "id", value: invoiceId }], {
	...rest,
	...(data.metadata !== undefined ? { metadata: data.metadata } : {}),
	collection_method: data.collection_method as CollectionMethod | undefined,
	...(dueDate ? { due_date: dueDate } : {}),
});
```

- [ ] **Step 4: Run the tests and confirm they pass.**

Run: `cd packages/senly && bunx vitest run --config ../../vitest.config.ts tests/api/routes/invoices/draft-invoice.integration.test.ts`
Expected: `Tests  8 passed (8)`, 0 skipped.

Then `cd packages/senly && bun run check-types`. Expected: exit 0.

- [ ] **Step 5: Format, lint, commit.**

```bash
bunx oxfmt packages/senly/src/db/adapters/internal-adapter.ts packages/senly/tests/api/routes/invoices/draft-invoice.integration.test.ts
bunx oxlint packages/senly
git add packages/senly/src/db/adapters/internal-adapter.ts packages/senly/tests/api/routes/invoices/draft-invoice.integration.test.ts
git commit -m "fix(core): keep days_until_due when updating an invoice" -m "The adapter dropped it, so changing a SEND_INVOICE draft's payment terms had no effect. It now sets due_date from the invoice's created_at, the anchor create already uses."
```

---

### Task A3: Line writes record events and audit rows

**Files:**

- Modify: `packages/senly/src/api/routes/invoice-items/index.ts`
  - imports :1-27
  - add `previousItemAttributes` after `mapInvoiceItemError`
  - create handler :63-75, update handler :129-145, delete handler :165-174
- Modify: `packages/senly/src/db/adapters/internal-adapter.ts:425-427` (`EventDataMap[INVOICE_ITEM_DELETED]`: `object: "line_item"` → `"invoice_item"`, which matches what `deleteInvoiceItem` returns)
- Modify: `packages/senly/tests/api/routes/invoice-items/index.test.ts:39-46` (`context()` helper)
- Modify: `docs/superpowers/specs/2026-09-26-studio-invoices-phase5-design.md` (append an As-built block)
- Test: `packages/senly/tests/api/routes/invoices/draft-invoice.integration.test.ts` (add one test)

**Interfaces:**

- Consumes:
  - `atomicStateChange(adapter, internalAdapter, { execute, event, afterEvent })` (`src/atom/atomic-state-change.ts:23-46`)
  - `runPostCommitEffects(ctx, { event, scope, task })` (`src/api/utils/post-commit-effects.ts:11`)
  - `emitEvent`, `buildEventData`, `getApiEventMeta` (`src/api/utils/event-schema.ts:73,99`)
  - `generateEventIdempotencyKey`. `INVOICE_ITEM_CREATED` and `INVOICE_ITEM_DELETED` are one-time keys; `INVOICE_ITEM_UPDATED` gets a nonce (`src/api/utils/generate-event-idempotency-key.ts:23,36`).
  - The route shape mirrors checkout-session create (`routes/checkout-sessions/index.ts:480-564`), including its audit `metadata: { request_id }`.
- Produces: the event, audit and runtime-event rows listed in this PR's "Produces" block. No failure runtime events. The invoice-item routes never emitted any, and nothing reads them.

- [ ] **Step 1: Write the failing test.** Add this import to the test file:

```ts
import { stripPrefix } from "@/core/db/utils";
```

Append this test inside the `describe` block:

```ts
test("records an event, an audit row and a runtime event for each line write", async () => {
	const invoice = await seedDraft();
	const price = await seedPrice(16, 1_000);
	emittedEvents.length = 0;

	const created = await createLine({
		invoice_id: invoice.id,
		price_id: price.id,
		description: "Seats",
		quantity: 1,
		unit_amount: 1_000,
	});
	await updateLine(created.id, { quantity: 2 });
	await deleteLine(created.id);

	const lineKey = stripPrefix(created.id);
	const { rows: events } = await kit.pool.query<{
		type: string;
		data: Record<string, unknown>;
	}>(
		"select type, data from events where object_type = 'invoice_item' and object_id = $1",
		[lineKey],
	);
	const byType = new Map(events.map((row) => [row.type, row.data]));
	expect([...byType.keys()].sort()).toEqual([
		"invoice_item.created",
		"invoice_item.deleted",
		"invoice_item.updated",
	]);
	expect(byType.get("invoice_item.created")?.invoice_item).toMatchObject({
		id: created.id,
		tax_amount: 160,
	});
	expect(byType.get("invoice_item.updated")?.previous_attributes).toEqual({
		quantity: 1,
		amount: 1_000,
		tax_amount: 160,
	});
	expect(byType.get("invoice_item.deleted")?.invoice_item).toEqual({
		id: created.id,
		object: "invoice_item",
		deleted: true,
	});

	const { rows: audits } = await kit.pool.query<{
		action: string;
		actor_type: string;
	}>(
		"select action, actor_type from audit_logs where object_type = 'invoice_item' and object_id = $1",
		[lineKey],
	);
	expect(audits.map((row) => row.action).sort()).toEqual([
		"CREATE",
		"DELETE",
		"UPDATE",
	]);
	expect(new Set(audits.map((row) => row.actor_type))).toEqual(
		new Set(["API"]),
	);

	expect(
		emittedEvents
			.map((event) => event.type)
			.filter((type) => type?.startsWith("invoice_item.")),
	).toEqual([
		"invoice_item.created",
		"invoice_item.updated",
		"invoice_item.deleted",
	]);
});
```

- [ ] **Step 2: Run the test and confirm it fails.**

Run: `cd packages/senly && bunx vitest run --config ../../vitest.config.ts tests/api/routes/invoices/draft-invoice.integration.test.ts -t "records an event"`
Expected: FAIL at the first `toEqual`: `expected [] to deeply equal [ 'invoice_item.created', … ]`.

- [ ] **Step 3: Fix the deleted-event payload type.** In `internal-adapter.ts:425-427`:

```ts
	[EventsEnum.INVOICE_ITEM_DELETED]: {
		invoice_item: { id: string; object: "invoice_item"; deleted: true };
	};
```

- [ ] **Step 4: Add the route imports and the previous-attributes diff.** In `routes/invoice-items/index.ts`:
  - Add `import { AuditAction, AuditActor, EventsEnum } from "@senly/shared";` after the `@senly/errors` import (:1).
  - Add these imports after `versionMiddleware` (:5):

```ts
import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getApiEventMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
```

- Add after the `openapi-responses` import (:11):

```ts
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
```

- Change the type import at :13-17 to include `InvoiceItemsResponse`:

```ts
import type {
	InvoiceItemCreateRequest,
	InvoiceItemListRequest,
	InvoiceItemsResponse,
	InvoiceItemUpdateRequest,
} from "@/core/schemas";
```

- Add after `mapInvoiceItemError`:

```ts
const TRACKED_ITEM_FIELDS = [
	"price_id",
	"description",
	"quantity",
	"unit_amount",
	"amount",
	"discount_amount",
	"tax_amount",
	"currency",
	"invoice_period_start",
	"invoice_period_end",
	"metadata",
] as const satisfies ReadonlyArray<keyof InvoiceItemsResponse>;

// Diffed from the stored line rather than echoed from the body, so the event
// also reports the amount and VAT the SDK recalculated.
const previousItemAttributes = (
	before: InvoiceItemsResponse,
	after: InvoiceItemsResponse,
): Record<string, unknown> => {
	const previous: Record<string, unknown> = {};
	for (const field of TRACKED_ITEM_FIELDS) {
		if (JSON.stringify(before[field]) !== JSON.stringify(after[field])) {
			previous[field] = before[field];
		}
	}
	return previous;
};
```

- [ ] **Step 5: Move the create handler to `atomicStateChange`.** Replace the body of `createInvoiceItem`'s handler (:63-75):

```ts
		async (ctx) => {
			try {
				const { invoice_id, price_id, ...rest } = ctx.body;
				const { result, event } = await atomicStateChange(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: () =>
							ctx.context.internalAdapter.createInvoiceItem({
								...rest,
								invoice_id: stripPrefix(invoice_id),
								...(price_id ? { price_id: stripPrefix(price_id) } : {}),
							}),
						event: (item) => ({
							type: EventsEnum.INVOICE_ITEM_CREATED,
							data: { invoice_item: item },
							object_type: "invoice_item",
							object_id: item.id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.INVOICE_ITEM_CREATED,
								item.id,
							),
						}),
						afterEvent: async ({ result: item, event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.CREATE,
								actor_type: AuditActor.API,
								object_type: "invoice_item",
								object_id: item.id,
								changes: { after: item },
								api_version: event.api_version,
								metadata: { request_id: ctx.context.requestId },
							});
						},
					},
				);

				await runPostCommitEffects(ctx, {
					event,
					scope: "invoice_item.create",
					task: async () => {
						emitEvent(ctx.context, {
							type: "invoice_item.created",
							data: buildEventData({
								domain: "invoice_item",
								action: "created",
								resource: result,
								apiEvent: getApiEventMeta(event),
							}),
						});
					},
				});

				return ctx.json(result, { status: 201 });
			} catch (error) {
				return mapInvoiceItemError(error);
			}
		},
```

- [ ] **Step 6: Move the update handler.** Replace the body of `updateInvoiceItem`'s handler (:129-145). It reads the stored line in the same transaction so it can diff it:

```ts
		async (ctx) => {
			try {
				const { id } = ctx.params;
				const { price_id, ...rest } = ctx.body;
				const { result, event } = await atomicStateChange(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: async () => {
							const before =
								await ctx.context.internalAdapter.findInvoiceItemById(id);
							if (!before) {
								throw new ApiError(
									`Invoice item ${id} not found`,
									"INVOICE_ITEM_NOT_FOUND",
									404,
								);
							}
							const item = await ctx.context.internalAdapter.updateInvoiceItem(
								id,
								{
									...rest,
									...(price_id !== undefined
										? { price_id: price_id ? stripPrefix(price_id) : null }
										: {}),
								},
							);
							return {
								item,
								previous_attributes: previousItemAttributes(before, item),
							};
						},
						event: ({ item, previous_attributes }) => ({
							type: EventsEnum.INVOICE_ITEM_UPDATED,
							data: { invoice_item: item, previous_attributes },
							object_type: "invoice_item",
							object_id: item.id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.INVOICE_ITEM_UPDATED,
								item.id,
							),
						}),
						afterEvent: async ({
							result: { item, previous_attributes },
							event,
						}) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.UPDATE,
								actor_type: AuditActor.API,
								object_type: "invoice_item",
								object_id: item.id,
								changes: { before: previous_attributes, after: item },
								api_version: event.api_version,
								metadata: { request_id: ctx.context.requestId },
							});
						},
					},
				);

				await runPostCommitEffects(ctx, {
					event,
					scope: "invoice_item.update",
					task: async () => {
						emitEvent(ctx.context, {
							type: "invoice_item.updated",
							data: buildEventData({
								domain: "invoice_item",
								action: "updated",
								resource: result.item,
								apiEvent: getApiEventMeta(event),
								details: {
									previousAttributes: result.previous_attributes,
								},
							}),
						});
					},
				});

				return ctx.json(result.item, { status: 200 });
			} catch (error) {
				return mapInvoiceItemError(error);
			}
		},
```

- [ ] **Step 7: Move the delete handler.** Replace the body of `deleteInvoiceItem`'s handler (:165-174):

```ts
		async (ctx) => {
			try {
				const { id } = ctx.params;
				const { result, event } = await atomicStateChange(
					ctx.context.adapter,
					ctx.context.internalAdapter,
					{
						execute: async () => {
							const existing =
								await ctx.context.internalAdapter.findInvoiceItemById(id);
							if (!existing) {
								throw new ApiError(
									`Invoice item ${id} not found`,
									"INVOICE_ITEM_NOT_FOUND",
									404,
								);
							}
							const deleted =
								await ctx.context.internalAdapter.deleteInvoiceItem(id);
							return { existing, deleted };
						},
						event: ({ deleted }) => ({
							type: EventsEnum.INVOICE_ITEM_DELETED,
							data: { invoice_item: deleted },
							object_type: "invoice_item",
							object_id: deleted.id,
							api_version: ctx.context.version,
							request_id: ctx.context.requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.INVOICE_ITEM_DELETED,
								deleted.id,
							),
						}),
						afterEvent: async ({ result: { existing, deleted }, event }) => {
							await ctx.context.internalAdapter.createAuditLog({
								action: AuditAction.DELETE,
								actor_type: AuditActor.API,
								object_type: "invoice_item",
								object_id: deleted.id,
								changes: { before: existing },
								api_version: event.api_version,
								metadata: { request_id: ctx.context.requestId },
							});
						},
					},
				);

				await runPostCommitEffects(ctx, {
					event,
					scope: "invoice_item.delete",
					task: async () => {
						emitEvent(ctx.context, {
							type: "invoice_item.deleted",
							data: buildEventData({
								domain: "invoice_item",
								action: "deleted",
								resource: result.deleted,
								apiEvent: getApiEventMeta(event),
								details: { previous: result.existing },
							}),
						});
					},
				});

				return ctx.json(result.deleted, { status: 200 });
			} catch (error) {
				return mapInvoiceItemError(error);
			}
		},
```

- [ ] **Step 8: Run the integration file and confirm it passes.**

Run: `cd packages/senly && bunx vitest run --config ../../vitest.config.ts tests/api/routes/invoices/draft-invoice.integration.test.ts`
Expected: `Tests  9 passed (9)`, 0 skipped.

- [ ] **Step 9: Fix the unit test's fake context.** `tests/api/routes/invoice-items/index.test.ts` now fails, because `atomicStateChange` calls `adapter.transaction`, `createEvent` and `createAuditLog`, and the fake context (:39-46) has none of them.

Run: `cd packages/senly && bunx vitest run --config ../../vitest.config.ts tests/api/routes/invoice-items/index.test.ts`
Expected before the fix: FAIL in `creates and forwards normalized invoice and price IDs` and `retrieves, updates, and deletes using public IDs`, with a TypeError reading `transaction`.

Replace `context` (:39-46) with:

```ts
const context = (methods: Partial<PaymentContext["internalAdapter"]>) =>
	({
		options: { version: "2026-08-27" },
		version: "2026-08-27",
		baseURL: "https://example.test",
		// Item writes run inside atomicStateChange; this runs the callback with no
		// real transaction and answers its event and audit writes.
		adapter: {
			transaction: async (run: (trx: unknown) => unknown) => run({}),
		},
		internalAdapter: {
			createEvent: async (input: { type: string; api_version: string }) => ({
				id: "evt_1",
				object_type: null,
				object_id: null,
				...input,
			}),
			createAuditLog: async () => ({}),
			findWebhookDeliveriesByEvent: async () => [],
			...methods,
		},
		runtimeEvents: { emit: () => undefined },
	}) as unknown as PaymentContext;
```

Run the same command. Expected: `Tests  3 passed (3)`.

- [ ] **Step 10: Type-check and lint.** Run:
  - `cd packages/senly && bun run check-types`
  - `bunx tsc -p tsconfig.vitest.json --noEmit`
  - `bunx oxlint packages/senly`

Expected: every command exits 0.

- [ ] **Step 11: Record what shipped.** Append this to `docs/superpowers/specs/2026-09-26-studio-invoices-phase5-design.md`. If the code differs from a bullet, change that bullet to match the code before committing.

```md
#### As-built block for the spec (SDK): the executor rewrites it to match what actually shipped

Shipped as designed in `packages/senly`:

- Every line write locks its invoice row with an `updated_at` bump, checks
  `DRAFT`, writes the line and re-sums the invoice from all its lines
  (`lockDraftInvoice`, `recalculateInvoiceTotals` in
  `src/db/adapters/internal-adapter.ts`). The sum walks the lines in batches
  of 100, because `findMany` caps unbounded reads at 100 rows.
- Line VAT is `floor((amount − discount_amount) × tax / 100)`, multiplied
  before dividing so integer rates stay exact. It is recomputed only when a
  line's quantity, unit amount or price changes. An unknown `price_id`
  answers `PRICE_NOT_FOUND` (404).
- `invoice_item.updated` carries `previous_attributes` diffed from the
  stored line, so it also lists the recalculated `amount` and `tax_amount`.
  Line events and audit rows use `object_type` `invoice_item`, with the
  line's bare number as `object_id`.
- `update` turns `days_until_due` into `due_date = created_at + days`, for
  `SEND_INVOICE` only. A `collection_method` in the same request wins over
  the stored one.
```

- [ ] **Step 12: Format and commit.**

```bash
bunx oxfmt packages/senly/src/api/routes/invoice-items/index.ts packages/senly/src/db/adapters/internal-adapter.ts packages/senly/tests/api/routes/invoice-items/index.test.ts packages/senly/tests/api/routes/invoices/draft-invoice.integration.test.ts
git add packages/senly/src/api/routes/invoice-items/index.ts packages/senly/src/db/adapters/internal-adapter.ts packages/senly/tests/api/routes/invoice-items/index.test.ts packages/senly/tests/api/routes/invoices/draft-invoice.integration.test.ts docs/superpowers/specs/2026-09-26-studio-invoices-phase5-design.md
git commit -m "feat(core): record events and audit rows for invoice line writes" -m "Line writes were bare adapter calls, so webhooks and the audit trail never saw them even though the invoice_item event types existed. They now run as state changes that write the event and audit row in the same transaction as the line."
```

**Gate (Main):** push `fix/sdk-invoice-line-totals`, open the PR to `dev`, wait for green CI, merge. PR C's write tests depend on this merge.

---

## PR B: Fixture invoice lines (`chore/fixture-invoice-lines`)

**Contract deviations:** none.

**Branch:** `chore/fixture-invoice-lines`, off `dev`. Independent of PRs A, C and D; merge first so C's reads and D's browser pass have lines to show.

**Files:**

- Modify: `apps/studio-fixture/src/seed.ts` (family constants :50-66, `SEEDED_TABLES` :71-89, `PRODUCT_NAMES` / `seedProducts` :231-300, `INVOICE_STATUSES` / `seedInvoices` :1029-1151, sequence reset in `main` :1720-1727)
- Modify: `apps/studio-fixture/README.md:71-90` (seeded-rows summary)
- Create: `packages/studio/tests/fixture-invoice-lines.test.ts`

**Produces** (PRs C and D rely on these rows):

- 27 `invoice_line_items` rows. Line ids are `serialFor(INVOICE_LINE, n)` = `18000000` … `18000026` (API id `il_18000000` …), in invoice order. The id sequence is moved past them, so the first line Studio creates gets `18000027`.
- Invoice totals are computed from the lines: `subtotal = Σamount`, `tax = Σtax_amount`, `discount = Σdiscount_amount`, `total = subtotal + tax − discount`, `amount_due = total − amount_paid`, the same rule PR A's recalculation writes.
- Taxed lines link to the Hardware Reader price `price_40030000-0005-4000-8000-0000002dc6c5` (unit 850 000, product VAT 16). Every other product has VAT 0. Free-text lines have `price_id` null and tax 0. Only subscription invoices (INV-1001…1010) carry a discount (INV-1001, 1005, 1009: 20 000 on an untaxed plan line). Manual invoices have none.
- The two drafts, for PR C tests and PR D's Finalize pass:

| Invoice                                   | Number   | Lines (ids)                                                               | subtotal | tax     | total     |
| ----------------------------------------- | -------- | ------------------------------------------------------------------------- | -------- | ------- | --------- |
| `in_40060000-0003-4000-8000-0000005b8d83` | INV-1004 | `il_18000003` Hardware Reader ×1, `il_18000004` Courier delivery, Nairobi | 885 000  | 136 000 | 1 021 000 |
| `in_40060000-000b-4000-8000-0000005b8d8b` | INV-1012 | `il_18000015` Hardware Reader ×1, `il_18000016` On-site installation      | 925 000  | 136 000 | 1 061 000 |

- Invoice `metadata` keeps `billingReason` and `ledger`. It no longer has `lines`.

Not in scope: paid invoices point at succeeded payment intents whose `amount` never matched the invoice total. That was true before this PR and this PR leaves it alone.

### Task B1: Seed invoice line items and derive invoice totals from them

**Files:**

- Modify: `apps/studio-fixture/src/seed.ts:66`, `:81`, `:240`, `:294`, `:1050`, `:1094-1151`, `:1723`
- Modify: `apps/studio-fixture/README.md:82`
- Test: `packages/studio/tests/fixture-invoice-lines.test.ts`

**Interfaces:**

- Consumes: `uuidFor(family, index)`, `serialFor(family, index)`, `iso(ms)`, `insertRows(table, columns, rows)`, `PRODUCT_NAMES`, `PRICE_SPECS`, `INVOICE_STATUSES`, the family constants `PRICE = 3`, `INVOICE = 6` (all in `seed.ts`); `createTestDatabase` / `integrationUnavailableReason` from `@/test-support/pg-harness`.
- Produces: `INVOICE_LINE = 18`, `productTax(index: number): number`, `type InvoiceLineSpec`, `INVOICE_LINE_SPECS: InvoiceLineSpec[][]` (indexed like `INVOICE_STATUSES`), `invoiceLine(spec: InvoiceLineSpec): SeededInvoiceLine`. All are module-private to `seed.ts`. The rows listed under **Produces** above.

The fixture has no test harness of its own. `packages/studio/tests/fixture-event-deliveries.test.ts` runs the real seed script against a throwaway Docker Postgres and checks an invariant. The new test copies that setup. It checks three things a Studio user would hit:

- an invoice whose lines don't add up to its totals;
- a line whose VAT contradicts its product;
- a line id sequence left behind the seeded ids. Studio's first "Add line" would then fail with a duplicate key.

- [ ] **Step 1: Write the failing test**

Create `packages/studio/tests/fixture-invoice-lines.test.ts`:

```ts
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The studio fixture's invoices must agree with their seeded line items the
 * way the SDK computes them, or Studio's invoice detail shows totals that its
 * own lines contradict. Runs the real seed script against a throwaway
 * database.
 */
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

const FIXTURE_DIR = fileURLToPath(
	new URL("../../../apps/studio-fixture", import.meta.url),
);

type InvoiceTotalsRow = {
	number: string;
	subtotal: number;
	tax: number;
	discount: number;
	total: number;
	amount_paid: number;
	amount_due: number;
	line_count: number;
	line_amount: number;
	line_tax: number;
	line_discount: number;
};

type LineRow = {
	id: string;
	quantity: number;
	unit_amount: number;
	amount: number;
	discount_amount: number;
	tax_amount: number;
	product_tax: number | null;
};

describe.skipIf(skip !== null)("studio fixture invoice lines", () => {
	let kit: TestDatabase;

	beforeAll(async () => {
		kit = await createTestDatabase();

		const seeded = spawnSync("bun", ["src/seed.ts"], {
			cwd: FIXTURE_DIR,
			env: { ...process.env, DATABASE_URL: kit.connectionString },
			encoding: "utf8",
		});
		if (seeded.status !== 0) {
			throw new Error(`seed failed:\n${seeded.stderr}`);
		}
	}, 180_000);

	afterAll(async () => {
		await kit?.teardown();
	});

	it("adds every invoice's lines up to its stored totals", async () => {
		const { rows } = await kit.pool.query<InvoiceTotalsRow>(
			`select i.number, i.subtotal, i.tax, i.discount, i.total,
			        i.amount_paid, i.amount_due,
			        count(l.id)::int as line_count,
			        coalesce(sum(l.amount), 0)::int as line_amount,
			        coalesce(sum(l.tax_amount), 0)::int as line_tax,
			        coalesce(sum(l.discount_amount), 0)::int as line_discount
			   from invoices i
			   left join invoice_line_items l on l.invoice_id = i.id
			  group by i.id
			  order by i.number`,
		);
		expect(rows.length).toBeGreaterThan(0);

		for (const invoice of rows) {
			const { number } = invoice;
			expect({ number, hasLines: invoice.line_count > 0 }).toEqual({
				number,
				hasLines: true,
			});
			expect({
				number,
				subtotal: invoice.line_amount,
				tax: invoice.line_tax,
				discount: invoice.line_discount,
			}).toEqual({
				number,
				subtotal: invoice.subtotal,
				tax: invoice.tax,
				discount: invoice.discount,
			});
			expect({ number, total: invoice.total }).toEqual({
				number,
				total: invoice.subtotal + invoice.tax - invoice.discount,
			});
			expect({ number, amountDue: invoice.amount_due }).toEqual({
				number,
				amountDue: invoice.total - invoice.amount_paid,
			});
		}
	});

	it("taxes each priced line by its product's VAT and free-text lines not at all", async () => {
		const { rows } = await kit.pool.query<LineRow>(
			`select l.id::text as id, l.quantity, l.unit_amount, l.amount,
			        l.discount_amount, l.tax_amount, p.tax as product_tax
			   from invoice_line_items l
			   left join prices pr on pr.id = l.price_id
			   left join products p on p.id = pr.product_id
			  order by l.id`,
		);

		for (const line of rows) {
			const tax =
				line.product_tax === null
					? 0
					: Math.floor(
							((line.amount - line.discount_amount) * line.product_tax) / 100,
						);
			expect({
				id: line.id,
				amount: line.amount,
				tax: line.tax_amount,
			}).toEqual({
				id: line.id,
				amount: line.quantity * line.unit_amount,
				tax,
			});
		}
		// With no taxed line the VAT rule above would pass on nothing.
		expect(rows.some((line) => line.tax_amount > 0)).toBe(true);
	});

	it("moves the line id sequence past the seeded lines", async () => {
		const { rows } = await kit.pool.query<{ past: boolean | null }>(
			`select nextval(pg_get_serial_sequence('invoice_line_items', 'id'))
			        > (select max(id) from invoice_line_items) as past`,
		);
		expect(rows).toEqual([{ past: true }]);
	});
});
```

- [ ] **Step 2: Run the test to verify it fails**

Needs Docker, which the harness uses to start Postgres.

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/fixture-invoice-lines.test.ts`

Expected: 3 failed.

- "adds every invoice's lines…" fails at the first invoice: `expected { number: 'INV-1001', hasLines: false } to deeply equal { number: 'INV-1001', hasLines: true }`.
- "taxes each priced line…" fails on `expected false to be true`, because no line rows exist.
- "moves the line id sequence…" fails with `[{ past: null }]`, because `max(id)` is null.

- [ ] **Step 3: Add the line family and table**

In `apps/studio-fixture/src/seed.ts`, after line 66 (`const DISCOUNT_PRODUCT = 17;`), add:

```ts
const INVOICE_LINE = 18;
```

In `SEEDED_TABLES` (`seed.ts:71-89`), insert `"invoice_line_items"` directly after `"invoices"` (line 81). It references `invoices`, `prices` and `discounts`, which are all seeded earlier in the list:

```ts
	"payment_intents",
	"invoices",
	"invoice_line_items",
	"discount_redemptions",
```

`main` truncates every listed table in one `truncate … cascade` statement (`seed.ts:1697-1701`). The `on delete restrict` FK from `invoice_line_items.invoice_id` to `invoices` does not block that. Listing the table makes the seed own it and prints its count.

In `main`, add the table to the sequence reset at `seed.ts:1723`. `id` is a `bigserial` (`schema.pg.sql:551`), and without this the SDK's next insert collides with `18000000`:

```ts
	for (const table of [
		"price_tiers",
		"discount_products",
		"invoice_line_items",
	]) {
```

- [ ] **Step 4: Make product VAT one shared rule**

After `PRODUCT_NAMES` (`seed.ts:240`), add:

```ts
/** Hardware Reader is the one physical good and the only product with VAT. */
const productTax = (index: number) =>
	PRODUCT_NAMES[index] === "Hardware Reader" ? 16 : 0;
```

In `seedProducts`, replace `physical ? 16 : 0,` (`seed.ts:294`) with:

```ts
			productTax(i),
```

The product's `tax` column and every line's `tax_amount` now come from this one function, so they cannot drift apart.

- [ ] **Step 5: Declare the line specs**

After `INVOICE_STATUSES` (`seed.ts:1029-1050`), add:

```ts
/** `PRICE_SPECS` indexes the invoice lines bill. */
const STARTER_MONTHLY = 0;
const GROWTH_MONTHLY = 2;
const SCALE_MONTHLY = 4;
const READER_PRICE = 5;
const SUPPORT_MONTHLY = 6;
const USAGE_CREDITS = 7;
const WORKSHOP_PRICE = 9;
const ENTERPRISE_MONTHLY = 11;

/** A line billed at a seeded price, or a free-text line with its own amount. */
type InvoiceLineSpec =
	| { price: number; quantity: number; discount?: number }
	| { description: string; quantity: number; unitAmount: number };

/**
 * Each invoice's lines, indexed like `INVOICE_STATUSES`. Invoices 0-9 bill
 * their subscription, the rest are manual. Discounts only reach subscription
 * invoices and sit on untaxed plan lines; Hardware Reader lines carry the VAT.
 */
const INVOICE_LINE_SPECS: InvoiceLineSpec[][] = [
	[{ price: STARTER_MONTHLY, quantity: 1, discount: 20_000 }],
	[{ price: GROWTH_MONTHLY, quantity: 2 }],
	[{ price: SCALE_MONTHLY, quantity: 3 }],
	[
		{ price: READER_PRICE, quantity: 1 },
		{
			description: "Courier delivery, Nairobi",
			quantity: 1,
			unitAmount: 35_000,
		},
	],
	[{ price: SUPPORT_MONTHLY, quantity: 1, discount: 20_000 }],
	[{ price: USAGE_CREDITS, quantity: 1_500 }],
	[{ price: WORKSHOP_PRICE, quantity: 1 }],
	[
		{ price: ENTERPRISE_MONTHLY, quantity: 1 },
		{ price: SUPPORT_MONTHLY, quantity: 1 },
	],
	[
		{ price: STARTER_MONTHLY, quantity: 1, discount: 20_000 },
		{ price: USAGE_CREDITS, quantity: 800 },
	],
	[{ price: GROWTH_MONTHLY, quantity: 2 }],
	[
		{ price: READER_PRICE, quantity: 2 },
		{
			description: "Courier delivery, Mombasa",
			quantity: 1,
			unitAmount: 60_000,
		},
	],
	[
		{ price: READER_PRICE, quantity: 1 },
		{ description: "On-site installation", quantity: 1, unitAmount: 75_000 },
	],
	[{ price: READER_PRICE, quantity: 1 }],
	[
		{
			description: "Integration support (hours)",
			quantity: 6,
			unitAmount: 45_000,
		},
	],
	[{ price: READER_PRICE, quantity: 3 }],
	[{ price: WORKSHOP_PRICE, quantity: 1 }],
	[
		{ price: READER_PRICE, quantity: 1 },
		{
			description: "Courier delivery, Kisumu",
			quantity: 1,
			unitAmount: 45_000,
		},
	],
	[
		{ price: USAGE_CREDITS, quantity: 2_500 },
		{ price: READER_PRICE, quantity: 1 },
	],
	[{ price: READER_PRICE, quantity: 2 }],
	[{ description: "Card reader repair", quantity: 1, unitAmount: 120_000 }],
];

type SeededInvoiceLine = {
	price: number | null;
	description: string;
	quantity: number;
	unitAmount: number;
	amount: number;
	discountAmount: number;
	taxAmount: number;
	recurring: boolean;
};

/**
 * A priced line bills its price's unit amount and takes its product's VAT by
 * the SDK's rule, `floor((amount - discount_amount) * tax / 100)`
 * (`internal-adapter.ts:3962-3967`); a free-text line has no VAT.
 */
const invoiceLine = (spec: InvoiceLineSpec): SeededInvoiceLine => {
	if ("description" in spec) {
		return {
			price: null,
			description: spec.description,
			quantity: spec.quantity,
			unitAmount: spec.unitAmount,
			amount: spec.quantity * spec.unitAmount,
			discountAmount: 0,
			taxAmount: 0,
			recurring: false,
		};
	}
	const price = PRICE_SPECS[spec.price];
	const name = PRODUCT_NAMES[price.product];
	const amount = spec.quantity * price.amount;
	const discountAmount = spec.discount ?? 0;
	return {
		price: spec.price,
		// The SDK names subscription lines "Starter Plan (monthly)".
		description:
			price.interval === null
				? name
				: `${name} (${price.interval.toLowerCase()}ly)`,
		quantity: spec.quantity,
		unitAmount: price.amount,
		amount,
		discountAmount,
		taxAmount: Math.floor(
			((amount - discountAmount) * productTax(price.product)) / 100,
		),
		recurring: price.type === "RECURRING",
	};
};
```

- [ ] **Step 6: Derive invoice totals from the lines and insert the lines**

In `seedInvoices`, replace `seed.ts:1094-1151`, from `const rows: unknown[][] = [];` through the function's closing `};`, with the code below. Line creation mirrors the SDK's subscription invoice lines at `internal-adapter.ts:3969-3987`:

- recurring lines carry the invoice period;
- one-time and free-text lines carry none;
- `metadata` is `{}`;
- `created_at` is the invoice's.

The invoice's `metadata` loses `lines`.

```ts
	const rows: unknown[][] = [];
	const lineRows: unknown[][] = [];
	for (let i = 0; i < INVOICE_STATUSES.length; i += 1) {
		const status = INVOICE_STATUSES[i];
		const customer = i < 10 ? i : (i * 3) % 40;
		const first = FIRST_NAMES[customer % FIRST_NAMES.length];
		const last = LAST_NAMES[(customer * 7) % LAST_NAMES.length];
		const periodStart = EPOCH - (30 - i) * DAY_MS;
		const periodEnd = periodStart + 30 * DAY_MS;
		let subtotal = 0;
		let tax = 0;
		let discount = 0;
		for (const spec of INVOICE_LINE_SPECS[i]) {
			const line = invoiceLine(spec);
			subtotal += line.amount;
			tax += line.taxAmount;
			discount += line.discountAmount;
			lineRows.push([
				serialFor(INVOICE_LINE, lineRows.length),
				uuidFor(INVOICE, i),
				line.price === null ? null : uuidFor(PRICE, line.price),
				line.description,
				line.quantity,
				line.unitAmount,
				line.amount,
				line.discountAmount,
				line.taxAmount,
				"KES",
				line.recurring ? iso(periodStart) : null,
				line.recurring ? iso(periodEnd) : null,
				JSON.stringify({}),
				iso(periodStart),
			]);
		}
		const total = subtotal + tax - discount;
		const paid = status === "PAID";
		const amountPaid = paid ? total : 0;
		const intent = paid ? succeeded[i % succeeded.length] : null;
		rows.push([
			uuidFor(INVOICE, i),
			`INV-${1_001 + i}`,
			intent === null ? null : uuidFor(PAYMENT_INTENT, intent),
			uuidFor(CUSTOMER, customer),
			i < 10 ? uuidFor(SUBSCRIPTION, i) : null,
			status,
			subtotal,
			tax,
			discount,
			total,
			amountPaid,
			total - amountPaid,
			"KES",
			iso(periodStart),
			iso(periodEnd),
			iso(periodStart + 37 * DAY_MS),
			i % 5 === 4 ? "SEND_INVOICE" : "CHARGE_AUTOMATICALLY",
			status !== "DRAFT",
			status === "UNCOLLECTIBLE" ? 4 : paid ? 1 : 0,
			status === "OPEN" ? iso(periodStart + 33 * DAY_MS) : null,
			`${first} ${last}`,
			`${first.toLowerCase()}.${last.toLowerCase()}${customer}@${EMAIL_DOMAINS[customer % EMAIL_DOMAINS.length]}`,
			`+2547${(10_000_000 + customer * 137_021).toString()}`,
			status === "OPEN" ? `tok_${(500_000 + i * 97).toString(36)}` : null,
			`Invoice for billing period starting ${iso(periodStart).slice(0, 10)}`,
			JSON.stringify({
				billingReason: i < 10 ? "subscription_cycle" : "manual",
				ledger: { code: `AR-${300 + i}`, currency: "KES" },
			}),
			status === "DRAFT" ? null : iso(periodStart + 30 * DAY_MS),
			paid ? iso(periodStart + 31 * DAY_MS) : null,
			status === "VOID" ? iso(periodStart + 32 * DAY_MS) : null,
			status === "UNCOLLECTIBLE" ? iso(periodStart + 45 * DAY_MS) : null,
			iso(periodStart),
			iso(periodStart + 31 * DAY_MS),
		]);
	}
	await insertRows("invoices", columns, rows);
	await insertRows(
		"invoice_line_items",
		[
			"id",
			"invoice_id",
			"price_id",
			"description",
			"quantity",
			"unit_amount",
			"amount",
			"discount_amount",
			"tax_amount",
			"currency",
			"period_start",
			"period_end",
			"metadata",
			"created_at",
		],
		lineRows,
	);
};
```

`seedInvoices` already runs after `seedPrices` in `main` (`seed.ts:1706`, `:1711`), so every `price_id` resolves. `subscription_item_id` and `discount_id` stay null: the fixture seeds no subscription items and no subscription discount links.

- [ ] **Step 7: Run the test to verify it passes**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/fixture-invoice-lines.test.ts`

Expected: `Test Files  1 passed (1)`, `Tests  3 passed (3)`.

Then run the other fixture test. It also spawns `seed.ts`, so this proves the new rows didn't break the seed for it:

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/fixture-event-deliveries.test.ts`

Expected: `Tests  1 passed (1)`.

- [ ] **Step 8: Type-check and lint the fixture**

Run: `cd apps/studio-fixture && bun run check-types && bunx oxlint src/seed.ts`

Expected: both commands print nothing and exit 0.

- [ ] **Step 9: Update the README summary**

In `apps/studio-fixture/README.md`, insert a row after `  invoices                 20` (line 82). Keep the seed's own `padEnd(22)` / `padStart(5)` alignment:

```
  invoices                 20
  invoice_line_items       27
  discount_redemptions    100
```

- [ ] **Step 10: Smoke the dev fixture through the SDK**

Seed the long-lived fixture, then read a draft back through the SDK's own invoice reader, the path PR C's lane uses:

Run: `cd apps/studio-fixture && bun run up && bun run seed`

Expected: the `seeded rows` summary includes `  invoice_line_items       27` and `  invoices                 20`.

Run:

```bash
cd apps/studio-fixture && bun -e '
const { senly } = await import("./src/senly.ts");
const ctx = await senly.$context;
for (const number of ["INV-1004", "INV-1012"]) {
	const invoice = await ctx.internalAdapter.findInvoiceByNumber(number);
	console.log(number, invoice?.status, invoice?.subtotal, invoice?.tax, invoice?.total, JSON.stringify(invoice?.metadata));
	for (const line of invoice?.lines ?? []) console.log("  ", line.id, line.description, line.quantity, line.amount);
}
process.exit(0);
'
```

Expected (line order within an invoice can differ):

```
INV-1004 DRAFT 885000 136000 1021000 {"billingReason":"subscription_cycle","ledger":{"code":"AR-303","currency":"KES"}}
   il_18000003 Hardware Reader 1 850000
   il_18000004 Courier delivery, Nairobi 1 35000
INV-1012 DRAFT 925000 136000 1061000 {"billingReason":"manual","ledger":{"code":"AR-311","currency":"KES"}}
   il_18000015 Hardware Reader 1 850000
   il_18000016 On-site installation 1 75000
```

- [ ] **Step 11: Check nothing else pins the old invoice data**

Run: `grep -rln --exclude-dir=node_modules "amountMinor\|INV-10" packages/studio/tests packages/studio/ui apps/studio-fixture --include=*.ts --include=*.tsx`

Expected: `apps/studio-fixture/src/seed.ts` and `packages/studio/tests/domain-lane.test.ts`, nothing else. `seed.ts` still matches on the event payloads' `amountMinor` (`seed.ts:1522`, `:1663`), which describe payment intents and stay as they are; confirm with `grep -n "amountMinor" apps/studio-fixture/src/seed.ts` that no hit is inside `seedInvoices`. The lane test inserts its own `INV-100x` invoices with explicit SQL and never runs the seed, so it needs no change. Fix any other hit before committing.

- [ ] **Step 12: Format and commit**

```bash
bunx oxfmt apps/studio-fixture/src/seed.ts apps/studio-fixture/README.md packages/studio/tests/fixture-invoice-lines.test.ts
git add apps/studio-fixture/src/seed.ts apps/studio-fixture/README.md packages/studio/tests/fixture-invoice-lines.test.ts
git commit -m "fix(studio-fixture): seed invoice line items that add up to their invoices" -m "Seeded invoices had totals but no line rows, only a lines array in metadata, so an invoice page had nothing to list and the drafts could not be finalized. Totals now come from the lines, taxed at the product's VAT the way the SDK does it, and the line id sequence moves past the seeded ids so the first line added through Studio does not collide."
```

Expected: the husky pre-commit hook (`oxlint`, `oxfmt --check`) passes and the commit lands.

### Task B2: Open the PR

- [ ] **Step 1: Push and open the PR**

```bash
git push -u origin chore/fixture-invoice-lines
gh pr create --base dev --title "fix(studio-fixture): seed invoice line items that add up to their invoices" --body "Seeds 27 invoice_line_items rows across the 20 fixture invoices and derives each invoice's subtotal, tax, discount and total from them with the SDK's VAT rule. The lines array leaves invoice metadata, both drafts get lines so Finalize has something to finalize, and the line id sequence is moved past the seeded ids."
```

Expected: `gh` prints the PR URL.

- [ ] **Step 2: Gate**

Wait for CI to go green on the PR. The orchestrator merges it into `dev` before PR C's read tests and PR D's browser pass depend on the rows.

---

## PR C: Server lane — invoice contract, reads, writes, routes (`feat/studio-invoices-lane`)

**Branch:** `feat/studio-invoices-lane`, from the latest `origin/dev`. The tests in C1, C2 and C5 need no database. C3's and C4's Docker-gated cases need PR A (`fix/sdk-invoice-line-totals`) merged, because they assert recalculated totals, line VAT, `PRICE_NOT_FOUND` and a persisted `days_until_due`. C6's live check also needs PR B (fixture lines).

**Waves:** C1 → C2 → (C3 ∥ C4) → C5 → C6. C3 owns `read.ts`, and C4 owns `write.ts` plus the fake callable trees in four existing test files, so they run side by side. C5 imports both.

**Files**

- Modify: `packages/studio/src/lanes/domain/contract.ts`, `errors.ts`, `read.ts`, `write.ts`, `index.ts`
- Modify: `packages/studio/ui/src/lib/domain-errors.ts` (LANE_COPY only; the map is exhaustive over `DomainErrorCode`)
- Modify (fake `DomainWriteCallables` literals only): `packages/studio/tests/domain-lane.test.ts`, `domain-phase3-contract.test.ts`, `domain-routes-catalog.test.ts`, `domain-writes-catalog.test.ts`
- Create: `packages/studio/tests/domain-invoices-contract.test.ts`, `domain-invoices-mapping.test.ts`, `domain-reads-invoices.test.ts`, `domain-writes-invoices.test.ts`, `domain-routes-invoices.test.ts`
- Modify (C6): `docs/superpowers/specs/2026-09-26-studio-invoices-phase5-design.md`, `docs/superpowers/specs/2026-09-08-senly-studio-design.md`

**Produces (PR D consumes these exact names)**

- Contract (`lanes/domain/contract.ts`):
  - Ids and enums: `invoiceIdSchema`, `invoiceLineIdSchema`, `subscriptionIdSchema`, `invoiceStatusSchema`/`InvoiceStatus`, `invoiceCollectionMethodSchema`/`InvoiceCollectionMethod`.
  - Rows: `invoiceSummarySchema`/`InvoiceSummary`, `invoiceListSchema`/`InvoiceList`, `invoiceLineSchema`/`InvoiceLine`, `invoiceFullSchema`/`InvoiceFull`, `invoiceDetailSchema`/`InvoiceDetail` = `{ invoice, lines, paymentIntents: PaymentIntentSummary[], timeline: EventSummary[] }`.
  - List query: `invoiceListQuerySchema`, `InvoiceListQuery`, `InvoiceListQueryInput`, `encodeInvoiceListQuery`, `decodeInvoiceListQuery`.
  - Write inputs: `invoiceCreateInputSchema` (`InvoiceCreateInput`, `InvoiceCreateInputDraft`), `invoiceUpdateInputSchema` (`InvoiceUpdateInput`), `invoiceLineCreateInputSchema` (`InvoiceLineCreateInput`, `InvoiceLineCreateInputDraft`), `invoiceLineUpdateInputSchema` (`InvoiceLineUpdateInput`), `invoiceLineDeletedSchema` (`InvoiceLineDeleted`).
  - Ten new ops and five new error codes (tables below).
- `DomainLane` methods: `listInvoices(query)`, `getInvoice(id)`, `createInvoice(payload)`, `updateInvoice(id, payload)`, `finalizeInvoice(id)`, `voidInvoice(id)`, `markInvoiceUncollectible(id)`, `createInvoiceLine(invoiceId, payload)`, `updateInvoiceLine(invoiceId, lineId, payload)`, `deleteInvoiceLine(invoiceId, lineId)`.
- UI copy: `LANE_COPY` entries for the five new codes (text in C1).

**Routes** (confirmed against the discount routes, `index.ts:980-1024`: base `DOMAIN_LANE_BASE` = `/api/studio/domain`, updates are `PUT` whatever verb the SDK route takes, creates answer 201)

| Method | Path                                                 | Op                            | Lane method                | Answer                      |
| ------ | ---------------------------------------------------- | ----------------------------- | -------------------------- | --------------------------- |
| GET    | `/api/studio/domain/invoices`                        | `invoices.list`               | `listInvoices`             | 200 `InvoiceList`           |
| GET    | `/api/studio/domain/invoices/:id`                    | `invoices.get`                | `getInvoice`               | 200 `InvoiceDetail`         |
| POST   | `/api/studio/domain/invoices`                        | `invoices.create`             | `createInvoice`            | 201 `InvoiceSummary`        |
| PUT    | `/api/studio/domain/invoices/:id`                    | `invoices.update`             | `updateInvoice`            | 200 `InvoiceSummary`        |
| POST   | `/api/studio/domain/invoices/:id/finalize`           | `invoices.finalize`           | `finalizeInvoice`          | 200 `InvoiceSummary`        |
| POST   | `/api/studio/domain/invoices/:id/void`               | `invoices.void`               | `voidInvoice`              | 200 `InvoiceSummary`        |
| POST   | `/api/studio/domain/invoices/:id/mark_uncollectible` | `invoices.mark_uncollectible` | `markInvoiceUncollectible` | 200 `InvoiceSummary`        |
| POST   | `/api/studio/domain/invoices/:id/lines`              | `invoice_lines.create`        | `createInvoiceLine`        | 201 `InvoiceLine`           |
| PUT    | `/api/studio/domain/invoices/:id/lines/:lineId`      | `invoice_lines.update`        | `updateInvoiceLine`        | 200 `InvoiceLine`           |
| DELETE | `/api/studio/domain/invoices/:id/lines/:lineId`      | `invoice_lines.delete`        | `deleteInvoiceLine`        | 200 `{ id, deleted: true }` |

List query string: `limit`, `starting_after`, `ending_before`, `status`, `customer` (`cus_…`), `subscription` (`sub_…`), `number`.

**Error codes**

| Lane code                | Status | SDK codes it translates                                                                                                                                              |
| ------------------------ | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unknown_invoice`        | 404    | `INVOICE_NOT_FOUND`; `INVOICE_ITEM_NOT_FOUND` on a line create (the item route's word for a missing invoice); a malformed `in_` id                                   |
| `unknown_invoice_line`   | 404    | `INVOICE_ITEM_NOT_FOUND`; a malformed `il_` id; a line that belongs to another invoice                                                                               |
| `invoice_not_draft`      | 409    | `INVOICE_NOT_DRAFT` (400 from the invoice update route, 409 from the item routes)                                                                                    |
| `invoice_has_no_lines`   | 400    | `INVOICE_NO_LINE_ITEMS`                                                                                                                                              |
| `invoice_status_changed` | 409    | `INVALID_STATUS_TRANSITION`, `INVOICE_ALREADY_FINALIZED`, `INVOICE_ALREADY_PAID`, `INVOICE_ALREADY_VOIDED`, `INVOICE_ALREADY_UNCOLLECTIBLE`, `INVOICE_NOT_FINALIZED` |

`PRICE_NOT_FOUND` (PR A, 404, `Price 'price_<uuid>' not found`) becomes `invalid_input`. `CUSTOMER_NOT_FOUND` and `SUBSCRIPTION_NOT_FOUND` on create also become `invalid_input`, as the discount create's 404 does.

**Contract deviations:** none. Additive choices, agreed with PlanPages and PlanSdk:

1. `InvoiceSummary` also carries `currency`. The header of `contract.ts:9-10` requires every amount to sit beside its currency.
2. `subscriptionIdSchema` is new. The `subscription` filter needs it, and the contract had no subscription id.
3. `number` is trimmed and upper-cased. The SDK only issues `INV-` plus upper-case hex (`db/utils/index.ts:121-124`), so an exact search stays exact while ignoring case.
4. `customerName` applies the customers list's own display rule (`ui/src/routes/customers/format.ts:7-17`) without the id fallback: first and last name, then the email's local part, then the phone. It is null when none of those exist.

**`daysUntilDue` source:** the SDK stores none. The invoice response (`invoice.schema.ts:106-140`) and the `invoices` table (`tables/invoices.ts`) have no `days_until_due`. `createInvoice` stores it as `due_date = created_at + days` (`internal-adapter.ts:5854-5860`). With PR A merged, `updateInvoice` uses the same anchor, which PlanSdk confirmed. `finalizeInvoice` reads the interval back as `due_date − created_at` (`internal-adapter.ts:6039-6044`), and may re-anchor the due date to the finalize time. The lane therefore derives `daysUntilDue = round((due_date − created_at) / 86 400)` only for a `DRAFT` `SEND_INVOICE` invoice. Every other invoice answers `null`, and its `dueDate` is what the page shows.

---

### Task C1: Invoice contract, error codes, copy

**Files:**

- Modify: `packages/studio/src/lanes/domain/contract.ts:12-22` (imports), `:53-87` (error codes and their doc comment), insert after `:1706` (after `DiscountDeleted`), `:1713-1748` (`domainOpSchema`)
- Modify: `packages/studio/src/lanes/domain/errors.ts:18-40` (`DOMAIN_ERROR_STATUS`)
- Modify: `packages/studio/ui/src/lib/domain-errors.ts:45-48` (insert after `unknown_discount`)
- Test: `packages/studio/tests/domain-invoices-contract.test.ts` (create)

**Interfaces:**

- Consumes: `customerIdSchema`, `paymentIntentSummarySchema`, `eventSummarySchema`, `DOMAIN_LIST_LIMIT_DEFAULT`, `DOMAIN_LIST_LIMIT_MAX` (all in `contract.ts`); `invoiceCreateRequestSchema`, `invoiceUpdateRequestSchema`, `invoiceItemCreateSchema`, `invoiceItemUpdateSchema` from `@senly/core/schemas`.
- Produces: every contract name listed in the section header, the five `DomainErrorCode` members with their statuses, and the ten `DomainOp` members.

- [ ] **Step 1: Write the failing test** `packages/studio/tests/domain-invoices-contract.test.ts`:

```ts
/**
 * The invoice additions to the domain lane's wire contract, as pure zod: the
 * id shapes (a line id is the SDK's row number, not a uuid), the list query's
 * round-trip and its number search, and the SDK write schemas the lane
 * validates against, with a line create's invoice id left to the path.
 */
import { describe, expect, it } from "vitest";

import {
	decodeInvoiceListQuery,
	encodeInvoiceListQuery,
	invoiceCreateInputSchema,
	invoiceIdSchema,
	invoiceLineCreateInputSchema,
	invoiceLineIdSchema,
	invoiceLineUpdateInputSchema,
	invoiceUpdateInputSchema,
} from "../src/lanes/domain/contract";

const INVOICE_ID = "in_01234567-89ab-cdef-0123-456789abcdef";
const OTHER_INVOICE_ID = "in_fedcba98-7654-3210-fedc-ba9876543210";
const CUSTOMER_ID = "cus_01234567-89ab-cdef-0123-456789abcdef";
const SUBSCRIPTION_ID = "sub_01234567-89ab-cdef-0123-456789abcdef";

describe("invoice ids", () => {
	it("accepts in_<uuid> and refuses another prefix or a bare uuid", () => {
		expect(invoiceIdSchema.safeParse(INVOICE_ID).success).toBe(true);
		expect(invoiceIdSchema.safeParse(CUSTOMER_ID).success).toBe(false);
		expect(
			invoiceIdSchema.safeParse("01234567-89ab-cdef-0123-456789abcdef").success,
		).toBe(false);
	});

	it("takes a line id as il_ and a row number, never a uuid or zero", () => {
		expect(invoiceLineIdSchema.safeParse("il_42").success).toBe(true);
		for (const id of [
			"il_0",
			"il_",
			"il_01234567-89ab-cdef-0123-456789abcdef",
			"42",
		]) {
			expect(invoiceLineIdSchema.safeParse(id).success, id).toBe(false);
		}
	});
});

describe("invoice list query", () => {
	it("decodes every filter and upper-cases the trimmed number", () => {
		const parsed = decodeInvoiceListQuery(
			new URLSearchParams(
				`status=OPEN&customer=${CUSTOMER_ID}&subscription=${SUBSCRIPTION_ID}&number=%20inv-1001%20`,
			),
		);
		expect(parsed.success).toBe(true);
		expect(parsed.data).toEqual({
			limit: 25,
			status: "OPEN",
			customer: CUSTOMER_ID,
			subscription: SUBSCRIPTION_ID,
			number: "INV-1001",
		});
	});

	it("refuses an unknown status, a blank or overlong number and a wrong id", () => {
		for (const query of [
			"status=PENDING",
			"number=%20%20",
			`number=${"9".repeat(21)}`,
			`customer=${INVOICE_ID}`,
			`subscription=${CUSTOMER_ID}`,
		]) {
			expect(
				decodeInvoiceListQuery(new URLSearchParams(query)).success,
				query,
			).toBe(false);
		}
	});

	it("refuses both cursors at once", () => {
		const parsed = decodeInvoiceListQuery(
			new URLSearchParams(
				`starting_after=${INVOICE_ID}&ending_before=${OTHER_INVOICE_ID}`,
			),
		);
		expect(parsed.success).toBe(false);
		expect(parsed.error?.issues[0]?.message).toContain("mutually exclusive");
	});

	it("round-trips every field through encode and decode", () => {
		const query = {
			limit: 50,
			startingAfter: INVOICE_ID,
			status: "DRAFT" as const,
			customer: CUSTOMER_ID,
			subscription: SUBSCRIPTION_ID,
			number: "INV-1001",
		};
		const parsed = decodeInvoiceListQuery(
			new URLSearchParams(encodeInvoiceListQuery(query)),
		);
		expect(parsed.success).toBe(true);
		expect(parsed.data).toEqual(query);
	});
});

describe("invoice write inputs", () => {
	it("needs days_until_due for a send-invoice draft, as the SDK does", () => {
		expect(
			invoiceCreateInputSchema.safeParse({
				customer_id: CUSTOMER_ID,
				collection_method: "SEND_INVOICE",
			}).success,
		).toBe(false);
		expect(
			invoiceCreateInputSchema.safeParse({
				customer_id: CUSTOMER_ID,
				collection_method: "SEND_INVOICE",
				days_until_due: 14,
			}).success,
		).toBe(true);
		expect(
			invoiceCreateInputSchema.parse({ customer_id: CUSTOMER_ID })
				.collection_method,
		).toBe("CHARGE_AUTOMATICALLY");
	});

	it("refuses an invoice or line update that changes nothing", () => {
		expect(invoiceUpdateInputSchema.safeParse({}).success).toBe(false);
		expect(
			invoiceUpdateInputSchema.safeParse({ description: "Retainer" }).success,
		).toBe(true);
		expect(invoiceLineUpdateInputSchema.safeParse({}).success).toBe(false);
		expect(
			invoiceLineUpdateInputSchema.safeParse({ quantity: 2 }).success,
		).toBe(true);
	});

	it("drops a line create's invoice id, which the path supplies", () => {
		expect(
			invoiceLineCreateInputSchema.parse({
				invoice_id: OTHER_INVOICE_ID,
				description: "Setup",
				unit_amount: 5_000,
			}),
		).toEqual({
			description: "Setup",
			quantity: 1,
			unit_amount: 5_000,
			currency: "KES",
		});
	});

	it("holds a line to the SDK's field rules", () => {
		for (const line of [
			{ description: "", unit_amount: 1 },
			{ description: "Setup", unit_amount: -1 },
			{ description: "Setup", unit_amount: 1.5 },
			{ description: "Setup", unit_amount: 1, quantity: 0 },
		]) {
			expect(
				invoiceLineCreateInputSchema.safeParse(line).success,
				JSON.stringify(line),
			).toBe(false);
		}
	});
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-invoices-contract.test.ts`
Expected: FAIL. `decodeInvoiceListQuery` and the other imports are `undefined` (`TypeError: … is not a function`).

- [ ] **Step 3: Add the SDK schemas to the imports** in `contract.ts:12-22`:

```ts
import {
	customerCreateSchema,
	customerUpdateSchema,
	discountCreateRequestSchema,
	discountUpdateRequestSchema,
	invoiceCreateRequestSchema,
	invoiceItemCreateSchema,
	invoiceItemUpdateSchema,
	invoiceUpdateRequestSchema,
	priceCreateSchema,
	priceTierCreateRequestSchema,
	priceUpdateSchema,
	productCreateRequestSchema,
	productUpdateRequestSchema,
} from "@senly/core/schemas";
```

- [ ] **Step 4: Add the five codes** in `contract.ts:53-87`. Replace the doc comment's second bullet and extend the enum:

```ts
 * - `unknown_<resource>`: no such payment intent, transaction, event,
 *   webhook endpoint, webhook delivery, product, price, discount, invoice or
 *   invoice line. A malformed id is the same verdict — a bad id is not that
 *   resource — so neither is distinguished from a row that is merely missing.
 * - `invoice_not_draft`: the write edits a draft, and the invoice has left
 *   DRAFT.
 * - `invoice_has_no_lines`: a draft cannot be finalized without a line.
 * - `invoice_status_changed`: the invoice's status no longer allows the
 *   action, because someone moved it first.
```

```ts
export const domainErrorCodeSchema = z.enum([
	"unknown_customer",
	"unknown_payment_intent",
	"unknown_transaction",
	"unknown_event",
	"unknown_webhook_endpoint",
	"unknown_webhook_delivery",
	"unknown_product",
	"unknown_price",
	"unknown_discount",
	"unknown_invoice",
	"unknown_invoice_line",
	"invoice_not_draft",
	"invoice_has_no_lines",
	"invoice_status_changed",
	"domain_unavailable",
	"invalid_query",
	"read_only",
	"invalid_input",
	"write_failed",
]);
```

- [ ] **Step 5: Insert the invoice contract** after `DiscountDeleted` (`contract.ts:1706`) and before the `domainOpSchema` doc comment:

```ts
// Invoices: drafts written through the SDK, statuses moved by its machine.

/** An invoice's public id, {@link customerIdSchema}'s verdict for `in_`. */
export const invoiceIdSchema = z
	.string()
	.regex(
		/^in_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected an invoice id of the form in_<uuid>",
	);

/** A line's public id: the SDK's bigint row id behind `il_`, not a uuid. */
export const invoiceLineIdSchema = z
	.string()
	.regex(
		/^il_[1-9]\d*$/,
		"Expected an invoice line id of the form il_<number>",
	);

/** A subscription's public id, {@link customerIdSchema}'s verdict for `sub_`. */
export const subscriptionIdSchema = z
	.string()
	.regex(
		/^sub_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a subscription id of the form sub_<uuid>",
	);

/** `InvoiceStatus` in `@senly/shared`. */
export const invoiceStatusSchema = z.enum([
	"DRAFT",
	"OPEN",
	"PAID",
	"VOID",
	"UNCOLLECTIBLE",
]);
export type InvoiceStatus = z.infer<typeof invoiceStatusSchema>;

/** `CollectionMethod` in `@senly/shared`. */
export const invoiceCollectionMethodSchema = z.enum([
	"CHARGE_AUTOMATICALLY",
	"SEND_INVOICE",
]);
export type InvoiceCollectionMethod = z.infer<
	typeof invoiceCollectionMethodSchema
>;

/**
 * An invoice as every invoice row shows it. `customerName` is read from the
 * customer row, never the invoice's snapshot columns, which api-created
 * invoices leave empty; null when the row is gone or names nobody.
 */
export const invoiceSummarySchema = z.object({
	id: z.string(),
	number: z.string(),
	status: invoiceStatusSchema,
	customerId: z.string(),
	customerName: z.string().nullable(),
	collectionMethod: invoiceCollectionMethodSchema,
	currency: z.string(),
	total: z.number().int(),
	amountDue: z.number().int(),
	dueDate: z.string().nullable(),
	createdAt: z.string(),
});
export type InvoiceSummary = z.infer<typeof invoiceSummarySchema>;

/** What `GET …/invoices` answers. */
export const invoiceListSchema = z.object({
	data: z.array(invoiceSummarySchema),
	hasMore: z.boolean(),
});
export type InvoiceList = z.infer<typeof invoiceListSchema>;

/** One line of an invoice, in the invoice's currency. */
export const invoiceLineSchema = z.object({
	id: z.string(),
	description: z.string(),
	quantity: z.number().int(),
	unitAmount: z.number().int(),
	amount: z.number().int(),
	taxAmount: z.number().int(),
	discountAmount: z.number().int(),
	priceId: z.string().nullable(),
	periodStart: z.string().nullable(),
	periodEnd: z.string().nullable(),
});
export type InvoiceLine = z.infer<typeof invoiceLineSchema>;

/**
 * An invoice as the detail route answers it. `daysUntilDue` is a draft's
 * send-invoice setting; the SDK keeps only the due date it produced, so the
 * lane reads the setting back from it and answers null once finalize may
 * have moved that date.
 */
export const invoiceFullSchema = invoiceSummarySchema.extend({
	description: z.string().nullable(),
	subscriptionId: z.string().nullable(),
	subtotal: z.number().int(),
	tax: z.number().int(),
	discount: z.number().int(),
	amountPaid: z.number().int(),
	daysUntilDue: z.number().int().nullable(),
	periodStart: z.string().nullable(),
	periodEnd: z.string().nullable(),
	finalizedAt: z.string().nullable(),
	paidAt: z.string().nullable(),
	voidedAt: z.string().nullable(),
	markedUncollectibleAt: z.string().nullable(),
});
export type InvoiceFull = z.infer<typeof invoiceFullSchema>;

/**
 * What `GET …/invoices/<id>` answers: the invoice, every line in the order
 * it was added, and its newest payment intents and events, each capped at
 * {@link DETAIL_RELATED_LIMIT}.
 */
export const invoiceDetailSchema = z.object({
	invoice: invoiceFullSchema,
	lines: z.array(invoiceLineSchema),
	paymentIntents: z.array(paymentIntentSummarySchema),
	timeline: z.array(eventSummarySchema),
});
export type InvoiceDetail = z.infer<typeof invoiceDetailSchema>;

/**
 * The invoices list's query: the SDK list's three filters plus an exact
 * number. Numbers are `INV-` and upper-case hex, so case is folded.
 */
export const invoiceListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(DOMAIN_LIST_LIMIT_MAX)
			.default(DOMAIN_LIST_LIMIT_DEFAULT),
		startingAfter: invoiceIdSchema.optional(),
		endingBefore: invoiceIdSchema.optional(),
		status: invoiceStatusSchema.optional(),
		customer: customerIdSchema.optional(),
		subscription: subscriptionIdSchema.optional(),
		number: z.string().trim().toUpperCase().min(1).max(20).optional(),
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);

/** The parsed query the lane runs: `limit` resolved to its default. */
export type InvoiceListQuery = z.infer<typeof invoiceListQuerySchema>;
/** The query a caller supplies: every field optional. */
export type InvoiceListQueryInput = z.input<typeof invoiceListQuerySchema>;

/** Serialize an invoices list query into the query string it accepts. */
export const encodeInvoiceListQuery = (
	query: InvoiceListQueryInput,
): string => {
	const params = new URLSearchParams();
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.startingAfter !== undefined) {
		params.set("starting_after", query.startingAfter);
	}
	if (query.endingBefore !== undefined) {
		params.set("ending_before", query.endingBefore);
	}
	if (query.status !== undefined) params.set("status", query.status);
	if (query.customer !== undefined) params.set("customer", query.customer);
	if (query.subscription !== undefined) {
		params.set("subscription", query.subscription);
	}
	if (query.number !== undefined) params.set("number", query.number);
	return params.toString();
};

/** Parse the query string produced by {@link encodeInvoiceListQuery}. */
export const decodeInvoiceListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<InvoiceListQuery> => {
	const limit = params.get("limit");
	return invoiceListQuerySchema.safeParse({
		// An unparseable limit stays a NaN so the schema rejects it, rather
		// than silently falling back to the default.
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		status: params.get("status") ?? undefined,
		customer: params.get("customer") ?? undefined,
		subscription: params.get("subscription") ?? undefined,
		number: params.get("number") ?? undefined,
	});
};

/**
 * What an invoice form may send: the SDK's own request schemas, aliased for
 * {@link customerUpdateInputSchema}'s reason.
 */
export const invoiceCreateInputSchema = invoiceCreateRequestSchema;
/** The parsed create the lane runs: the SDK's defaults filled in. */
export type InvoiceCreateInput = z.infer<typeof invoiceCreateInputSchema>;
/** What a form supplies: the defaulted fields optional. */
export type InvoiceCreateInputDraft = z.input<typeof invoiceCreateInputSchema>;

export const invoiceUpdateInputSchema = invoiceUpdateRequestSchema;
export type InvoiceUpdateInput = z.infer<typeof invoiceUpdateInputSchema>;

// zod refuses `.omit()` on a refined object, so the shape is rebuilt without
// `invoice_id`. The SDK's period refinement still runs: the item route
// validates the full request the lane sends.
const { invoice_id: _invoiceId, ...invoiceLineCreateShape } =
	invoiceItemCreateSchema.shape;

/** A line create without its invoice: the lane fills that in from the path. */
export const invoiceLineCreateInputSchema = z.object(invoiceLineCreateShape);
export type InvoiceLineCreateInput = z.infer<
	typeof invoiceLineCreateInputSchema
>;
export type InvoiceLineCreateInputDraft = z.input<
	typeof invoiceLineCreateInputSchema
>;

export const invoiceLineUpdateInputSchema = invoiceItemUpdateSchema;
export type InvoiceLineUpdateInput = z.infer<
	typeof invoiceLineUpdateInputSchema
>;

/** What a line delete answers, trimmed as {@link customerDeletedSchema}. */
export const invoiceLineDeletedSchema = z.object({
	id: z.string(),
	deleted: z.literal(true),
});
export type InvoiceLineDeleted = z.infer<typeof invoiceLineDeletedSchema>;
```

- [ ] **Step 6: Add the ten ops** at the end of `domainOpSchema` (`contract.ts:1747`, after `"discounts.delete",`):

```ts
	"invoices.list",
	"invoices.get",
	"invoices.create",
	"invoices.update",
	"invoices.finalize",
	"invoices.void",
	"invoices.mark_uncollectible",
	"invoice_lines.create",
	"invoice_lines.update",
	"invoice_lines.delete",
```

- [ ] **Step 7: Add the statuses** in `errors.ts`, after `unknown_discount: 404,` (`errors.ts:28`):

```ts
	unknown_invoice: 404,
	unknown_invoice_line: 404,
	// The invoice moved on under the caller: a conflict with its current
	// state, not a verdict on the payload.
	invoice_not_draft: 409,
	invoice_status_changed: 409,
	invoice_has_no_lines: 400,
```

- [ ] **Step 8: Add the copy** in `ui/src/lib/domain-errors.ts`, after the `unknown_discount` entry (`:45-48`). Use the text exactly as written:

```ts
	unknown_invoice: {
		title: "No such invoice",
		body: "This instance has no invoice with that id; it may have been deleted, or belong to another environment. Check the id, or find the invoice in the list.",
	},
	unknown_invoice_line: {
		title: "No such invoice line",
		body: "This invoice has no line with that id; it may have been removed. The invoice has been reloaded with its current lines.",
	},
	invoice_not_draft: {
		title: "This invoice is no longer a draft",
		body: "Only a draft invoice can be edited or have its lines changed, and this one has been finalized or voided. The invoice has been reloaded with its current status.",
	},
	invoice_has_no_lines: {
		title: "This invoice has no lines",
		body: "A draft needs at least one line before it can be finalized. Add a line, then finalize again.",
	},
	invoice_status_changed: {
		title: "The invoice's status changed",
		body: "Its status moved before this action reached the instance, so it no longer applies. The invoice has been reloaded with the actions it allows now.",
	},
```

- [ ] **Step 9: Run the test and confirm it passes**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-invoices-contract.test.ts tests/domain-lane.test.ts`
Expected: PASS. The new file has 10 tests. In `domain-lane.test.ts`, "answers every error code with exactly one status" iterates `domainErrorCodeSchema.options`, so it also covers the five new codes (its Docker-gated cases need the containers up).

- [ ] **Step 10: Type-check all three configs**

Run: `bunx tsc -p packages/studio/tsconfig.json --noEmit && bunx tsc -p packages/studio/tsconfig.tests.json --noEmit && bunx tsc -p packages/studio/ui/tsconfig.json --noEmit`
Expected: exit 0. The UI config must be clean because `LANE_COPY` is a `Record<DomainErrorCode, LaneCopy>`, so missing copy would be a type error.

- [ ] **Step 11: Format and commit**

```bash
bunx oxfmt packages/studio/src/lanes/domain/contract.ts packages/studio/src/lanes/domain/errors.ts packages/studio/ui/src/lib/domain-errors.ts packages/studio/tests/domain-invoices-contract.test.ts
git add packages/studio/src/lanes/domain/contract.ts packages/studio/src/lanes/domain/errors.ts packages/studio/ui/src/lib/domain-errors.ts packages/studio/tests/domain-invoices-contract.test.ts
git commit -m "feat(studio): contract for invoices" -m "Invoices get their wire shapes, list query and SDK-backed write inputs before any route uses them. The line create drops invoice_id because the path names the invoice, and the five new error codes get their copy now, since the UI's copy map must cover every code."
```

---

### Task C2: Invoice mappers and error translation

**Files:**

- Modify: `packages/studio/src/lanes/domain/read.ts:28-81` (type imports), `:368-377` (`SdkInvoice`), after `:380` (`SdkList`), after `:657` (`isoFromUnix`), after `:965` (`toDiscountRedemption`)
- Modify: `packages/studio/src/lanes/domain/errors.ts` (append after `toDomainError`, `:168-210`)
- Test: `packages/studio/tests/domain-invoices-mapping.test.ts` (create)

**Interfaces:**

- Consumes: C1's `InvoiceSummary`, `InvoiceFull`, `InvoiceLine`, `InvoiceStatus`, `InvoiceCollectionMethod`, `DomainErrorCode`.
- Produces (C3, C4 and C5 import these):
  - `read.ts` types: `SdkInvoice` (exported and widened; the customer detail's `toInvoice` still compiles against it), `SdkInvoiceLine`.
  - `read.ts` mappers: `customerDisplayName(customer: SdkCustomer): string | null`, `toInvoiceSummary(invoice: SdkInvoice, customerName: string | null): InvoiceSummary`, `toInvoiceFull(invoice: SdkInvoice, customerName: string | null): InvoiceFull`, `toInvoiceLine(line: SdkInvoiceLine): InvoiceLine`.
  - `errors.ts`: `toInvoiceDomainError(cause: unknown, overrides?: Readonly<Record<string, DomainErrorCode>>): StudioDomainError`.

- [ ] **Step 1: Write the failing test** `packages/studio/tests/domain-invoices-mapping.test.ts`:

```ts
/**
 * The invoice lane's own decisions, pure: which name an invoice row shows,
 * where `daysUntilDue` comes from when the SDK stores only a due date, the
 * seconds-to-ISO edge, and which lane code each SDK refusal becomes.
 */
import { describe, expect, it } from "vitest";

import { toInvoiceDomainError } from "../src/lanes/domain/errors";
import {
	customerDisplayName,
	toInvoiceFull,
	toInvoiceLine,
} from "../src/lanes/domain/read";
import type { SdkCustomer, SdkInvoice } from "../src/lanes/domain/read";

const DAY = 86_400;
const CREATED = 1_700_000_000;

const customer: SdkCustomer = {
	id: "cus_0199a0a0-0000-7000-8000-000000000001",
	email: "ada@example.com",
	phone_number: "+254700000001",
	first_name: "Ada",
	last_name: "Lovelace",
	external_id: null,
	created_at: CREATED,
};

const draft: SdkInvoice = {
	id: "in_0199a0a0-0000-7000-8000-000000000002",
	number: "INV-0000ABCD",
	status: "DRAFT",
	customer_id: customer.id,
	subscription_id: null,
	collection_method: "SEND_INVOICE",
	currency: "KES",
	subtotal: 0,
	tax: 0,
	discount: 0,
	total: 0,
	amount_paid: 0,
	amount_due: 0,
	description: null,
	period: { start: null, end: null },
	due_date: CREATED + 14 * DAY,
	finalized_at: null,
	paid_at: null,
	voided_at: null,
	marked_uncollectible_at: null,
	created_at: CREATED,
};

/** An `ApiError` as a callable rejects with it, one link deep. */
const refusal = (
	statusCode: number,
	errorCode: string,
	message: string,
): Error =>
	Object.assign(new Error(message), {
		name: "ENDPOINT_ERROR",
		cause: Object.assign(new Error(message), { statusCode, errorCode }),
	});

describe("customerDisplayName", () => {
	it("prefers the name, then the email's local part, then the phone", () => {
		expect(customerDisplayName(customer)).toBe("Ada Lovelace");
		expect(customerDisplayName({ ...customer, last_name: null })).toBe("Ada");
		expect(
			customerDisplayName({ ...customer, first_name: null, last_name: "" }),
		).toBe("ada");
		expect(
			customerDisplayName({
				...customer,
				first_name: null,
				last_name: null,
				email: null,
			}),
		).toBe("+254700000001");
		expect(
			customerDisplayName({
				...customer,
				first_name: null,
				last_name: null,
				email: "",
				phone_number: "",
			}),
		).toBeNull();
	});
});

describe("toInvoiceFull", () => {
	it("reads a send-invoice draft's days until due back from its due date", () => {
		expect(toInvoiceFull(draft, "Ada Lovelace")).toMatchObject({
			customerName: "Ada Lovelace",
			daysUntilDue: 14,
			dueDate: "2023-11-28T22:13:20.000Z",
			createdAt: "2023-11-14T22:13:20.000Z",
		});
	});

	it("answers null once finalize may have moved the date, and without one", () => {
		expect(
			toInvoiceFull(
				{ ...draft, status: "OPEN", finalized_at: CREATED + DAY },
				null,
			).daysUntilDue,
		).toBeNull();
		expect(
			toInvoiceFull(
				{ ...draft, collection_method: "CHARGE_AUTOMATICALLY", due_date: null },
				null,
			).daysUntilDue,
		).toBeNull();
	});

	it("turns unix seconds into ISO strings and keeps nulls null", () => {
		expect(
			toInvoiceFull(
				{
					...draft,
					status: "VOID",
					period: { start: CREATED, end: null },
					finalized_at: CREATED + DAY,
					voided_at: CREATED + 2 * DAY,
				},
				null,
			),
		).toMatchObject({
			periodStart: "2023-11-14T22:13:20.000Z",
			periodEnd: null,
			finalizedAt: "2023-11-15T22:13:20.000Z",
			voidedAt: "2023-11-16T22:13:20.000Z",
			paidAt: null,
			markedUncollectibleAt: null,
		});
		expect(
			toInvoiceLine({
				id: "il_7",
				invoice_id: draft.id,
				price_id: null,
				description: "Setup",
				quantity: 2,
				unit_amount: 2_500,
				amount: 5_000,
				discount_amount: 0,
				tax_amount: 0,
				invoice_period_start: CREATED,
				invoice_period_end: null,
				created_at: CREATED,
			}),
		).toEqual({
			id: "il_7",
			description: "Setup",
			quantity: 2,
			unitAmount: 2_500,
			amount: 5_000,
			taxAmount: 0,
			discountAmount: 0,
			priceId: null,
			periodStart: "2023-11-14T22:13:20.000Z",
			periodEnd: null,
		});
	});
});

describe("toInvoiceDomainError", () => {
	it("re-codes each invoice refusal and keeps the api's sentence", () => {
		const cases: Array<[number, string, string]> = [
			[404, "INVOICE_NOT_FOUND", "unknown_invoice"],
			[404, "INVOICE_ITEM_NOT_FOUND", "unknown_invoice_line"],
			[400, "INVOICE_NOT_DRAFT", "invoice_not_draft"],
			[409, "INVOICE_NOT_DRAFT", "invoice_not_draft"],
			[400, "INVOICE_NO_LINE_ITEMS", "invoice_has_no_lines"],
			[409, "INVALID_STATUS_TRANSITION", "invoice_status_changed"],
			[400, "INVALID_STATUS_TRANSITION", "invoice_status_changed"],
			[400, "INVOICE_ALREADY_FINALIZED", "invoice_status_changed"],
			[400, "INVOICE_ALREADY_PAID", "invoice_status_changed"],
			[400, "INVOICE_ALREADY_VOIDED", "invoice_status_changed"],
			[400, "INVOICE_ALREADY_UNCOLLECTIBLE", "invoice_status_changed"],
			[400, "INVOICE_NOT_FINALIZED", "invoice_status_changed"],
			[404, "PRICE_NOT_FOUND", "invalid_input"],
		];
		for (const [status, sdkCode, laneCode] of cases) {
			const error = toInvoiceDomainError(
				refusal(status, sdkCode, `sentence for ${sdkCode}`),
			);
			expect(error.code, `${status} ${sdkCode}`).toBe(laneCode);
			expect(error.message, sdkCode).toBe(`sentence for ${sdkCode}`);
		}
	});

	it("lets one call site read a code its own way", () => {
		expect(
			toInvoiceDomainError(
				refusal(404, "INVOICE_ITEM_NOT_FOUND", "Invoice x not found"),
				{ INVOICE_ITEM_NOT_FOUND: "unknown_invoice" },
			).code,
		).toBe("unknown_invoice");
	});

	it("leaves a refusal it does not know to the shared translation", () => {
		expect(
			toInvoiceDomainError(
				refusal(404, "CUSTOMER_NOT_FOUND", "No customer found with id: 'x'"),
			).code,
		).toBe("unknown_customer");
		expect(toInvoiceDomainError(new Error("connection reset")).code).toBe(
			"write_failed",
		);
	});
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-invoices-mapping.test.ts`
Expected: FAIL (`toInvoiceDomainError is not a function`).

- [ ] **Step 3: Widen `SdkInvoice` and add `SdkInvoiceLine`.** Replace `read.ts:368-377` with:

```ts
/**
 * An invoice as the SDK returns it, from the adapter and from `$api` alike
 * (the api's response schema keeps `period`, not the adapter's flat
 * `period_start`). Timestamps are unix seconds.
 */
export type SdkInvoice = {
	id: string;
	number: string;
	status: string;
	customer_id: string;
	subscription_id: string | null;
	collection_method: string;
	currency: string;
	subtotal: number;
	tax: number;
	discount: number;
	total: number;
	amount_paid: number;
	amount_due: number;
	description: string | null;
	period: { start: number | null; end: number | null };
	due_date: number | null;
	finalized_at: number | null;
	paid_at: number | null;
	voided_at: number | null;
	marked_uncollectible_at: number | null;
	created_at: number;
};

/** An invoice line as the item finders and routes return it. Unix seconds. */
export type SdkInvoiceLine = {
	id: string;
	invoice_id: string;
	price_id: string | null;
	description: string;
	quantity: number;
	unit_amount: number;
	amount: number;
	discount_amount: number;
	tax_amount: number;
	invoice_period_start: number | null;
	invoice_period_end: number | null;
	created_at: number;
};
```

- [ ] **Step 4: Add the type imports** to the `import type { … } from "./contract"` block (`read.ts:28-81`), in alphabetical order: `InvoiceCollectionMethod`, `InvoiceFull`, `InvoiceLine`, `InvoiceStatus`, `InvoiceSummary`.

- [ ] **Step 5: Add a nullable ISO helper** directly after `isoFromUnix` (`read.ts:655-657`):

```ts
const isoOrNull = (seconds: number | null): string | null =>
	seconds === null ? null : isoFromUnix(seconds);
```

- [ ] **Step 6: Add the mappers** after `toDiscountRedemption` (`read.ts:958-965`):

```ts
/**
 * What to call a customer on an invoice row: the customers list's own order
 * (name, then the email's local part, then the phone), less its id
 * fallback, since the row already carries the id. Null when there is none.
 */
export const customerDisplayName = (customer: SdkCustomer): string | null => {
	const name = [customer.first_name, customer.last_name]
		.filter((part): part is string => part !== null && part !== "")
		.join(" ");
	if (name !== "") return name;
	if (customer.email !== null && customer.email !== "") {
		const at = customer.email.indexOf("@");
		return at === -1 ? customer.email : customer.email.slice(0, at);
	}
	return customer.phone_number === "" ? null : customer.phone_number;
};

const SECONDS_PER_DAY = 86_400;

/**
 * The SDK keeps no `days_until_due` on an invoice. Create and update turn it
 * into `due_date = created_at + days`, and finalize reads the interval back
 * the same way before it may re-anchor the date to its own time. Only a
 * draft still holds the setting, so every other invoice answers null.
 */
const daysUntilDueOf = (invoice: SdkInvoice): number | null =>
	invoice.status === "DRAFT" &&
	invoice.collection_method === "SEND_INVOICE" &&
	invoice.due_date !== null
		? Math.round((invoice.due_date - invoice.created_at) / SECONDS_PER_DAY)
		: null;

/**
 * Status and collection method arrive as the Postgres enum labels, which the
 * columns constrain, so the casts only re-attach the wire's unions.
 */
export const toInvoiceSummary = (
	invoice: SdkInvoice,
	customerName: string | null,
): InvoiceSummary => ({
	id: invoice.id,
	number: invoice.number,
	status: invoice.status as InvoiceStatus,
	customerId: invoice.customer_id,
	customerName,
	collectionMethod: invoice.collection_method as InvoiceCollectionMethod,
	currency: invoice.currency,
	total: invoice.total,
	amountDue: invoice.amount_due,
	dueDate: isoOrNull(invoice.due_date),
	createdAt: isoFromUnix(invoice.created_at),
});

export const toInvoiceFull = (
	invoice: SdkInvoice,
	customerName: string | null,
): InvoiceFull => ({
	...toInvoiceSummary(invoice, customerName),
	description: invoice.description,
	subscriptionId: invoice.subscription_id,
	subtotal: invoice.subtotal,
	tax: invoice.tax,
	discount: invoice.discount,
	amountPaid: invoice.amount_paid,
	daysUntilDue: daysUntilDueOf(invoice),
	periodStart: isoOrNull(invoice.period.start),
	periodEnd: isoOrNull(invoice.period.end),
	finalizedAt: isoOrNull(invoice.finalized_at),
	paidAt: isoOrNull(invoice.paid_at),
	voidedAt: isoOrNull(invoice.voided_at),
	markedUncollectibleAt: isoOrNull(invoice.marked_uncollectible_at),
});

export const toInvoiceLine = (line: SdkInvoiceLine): InvoiceLine => ({
	id: line.id,
	description: line.description,
	quantity: line.quantity,
	unitAmount: line.unit_amount,
	amount: line.amount,
	taxAmount: line.tax_amount,
	discountAmount: line.discount_amount,
	priceId: line.price_id,
	periodStart: isoOrNull(line.invoice_period_start),
	periodEnd: isoOrNull(line.invoice_period_end),
});
```

- [ ] **Step 7: Add the invoice error translation** at the end of `errors.ts` (after `toDomainError`, `:168-210`):

```ts
/**
 * The SDK's own error code under a callable rejection, or null. Walked like
 * {@link apiStatus}: the route's `ApiError` rides an `EndpointError`'s cause.
 */
const apiErrorCode = (cause: unknown): string | null => {
	let current: unknown = cause;
	for (let depth = 0; depth < 4; depth += 1) {
		if (current === null || typeof current !== "object") return null;
		// SAFETY: `current` is a non-null object on this line; both members
		// are optional and `unknown`, and each is checked before it is used.
		const candidate = current as { errorCode?: unknown; cause?: unknown };
		if (typeof candidate.errorCode === "string") return candidate.errorCode;
		current = candidate.cause;
	}
	return null;
};

/**
 * The lane code each SDK code an invoice or line write answers becomes. The
 * status verdicts all tell the reader one thing, that the invoice moved on
 * before the action arrived, whether the machine refused the transition
 * (400) or the conditional update lost a race (409).
 */
const INVOICE_ERROR_CODES: Readonly<Record<string, DomainErrorCode>> = {
	INVOICE_NOT_FOUND: "unknown_invoice",
	INVOICE_ITEM_NOT_FOUND: "unknown_invoice_line",
	INVOICE_NOT_DRAFT: "invoice_not_draft",
	INVOICE_NO_LINE_ITEMS: "invoice_has_no_lines",
	INVALID_STATUS_TRANSITION: "invoice_status_changed",
	INVOICE_ALREADY_FINALIZED: "invoice_status_changed",
	INVOICE_ALREADY_PAID: "invoice_status_changed",
	INVOICE_ALREADY_VOIDED: "invoice_status_changed",
	INVOICE_ALREADY_UNCOLLECTIBLE: "invoice_status_changed",
	INVOICE_NOT_FINALIZED: "invoice_status_changed",
	// The price a line named, not the line: the payload's fault.
	PRICE_NOT_FOUND: "invalid_input",
};

/**
 * Translate an invoice or line write's rejection: {@link toDomainError}'s
 * sentence, re-coded by the SDK's own error code. `overrides` lets one call
 * site read a code differently, such as the item create, which reports a
 * missing invoice as a missing item.
 */
export const toInvoiceDomainError = (
	cause: unknown,
	overrides: Readonly<Record<string, DomainErrorCode>> = {},
): StudioDomainError => {
	const translated = toDomainError(cause, "write_failed");
	const sdkCode = apiErrorCode(cause);
	if (sdkCode === null) return translated;
	const code = overrides[sdkCode] ?? INVOICE_ERROR_CODES[sdkCode];
	return code === undefined
		? translated
		: new StudioDomainError(code, translated.message);
};
```

- [ ] **Step 8: Run the test and confirm it passes**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-invoices-mapping.test.ts`
Expected: PASS (7 tests). The last case also prints `studio domain lane: connection reset` to stderr, which is `toDomainError`'s own logging.

- [ ] **Step 9: Type-check**

Run: `bunx tsc -p packages/studio/tsconfig.json --noEmit && bunx tsc -p packages/studio/tsconfig.tests.json --noEmit`
Expected: exit 0.

- [ ] **Step 10: Format and commit**

```bash
bunx oxfmt packages/studio/src/lanes/domain/read.ts packages/studio/src/lanes/domain/errors.ts packages/studio/tests/domain-invoices-mapping.test.ts
git add packages/studio/src/lanes/domain/read.ts packages/studio/src/lanes/domain/errors.ts packages/studio/tests/domain-invoices-mapping.test.ts
git commit -m "feat(studio): map invoices and their sdk refusals to the wire" -m "The SDK stores no days_until_due, so a draft's setting is read back from its due date the same way finalize reads it. Invoice refusals are re-coded by the SDK's error code, because the HTTP status alone cannot tell a finalized draft from a missing one."
```

---

### Task C3: Invoice reads

**Files:**

- Modify: `packages/studio/src/lanes/domain/read.ts:11-27` (value imports), after `:380` (`InvoiceFilter`), `:537-542` (`listInvoices` filter type), after `:639` (new finders), append after `:2255`
- Test: `packages/studio/tests/domain-reads-invoices.test.ts` (create; Docker-gated; needs PR A merged)

**Interfaces:**

- Consumes: C1's `invoiceIdSchema`, `InvoiceList`, `InvoiceListQuery`, `InvoiceDetail`; C2's `SdkInvoice`, `SdkInvoiceLine`, `customerDisplayName`, `toInvoiceSummary`, `toInvoiceFull`, `toInvoiceLine`; the existing `toPaymentIntentSummary`, `toEventSummary`, `CUSTOMER_ID_PREFIX`, `DETAIL_RELATED_LIMIT`.
- Produces (C5 imports these):
  - Reads: `readInvoices(ctx, query: InvoiceListQuery): Promise<InvoiceList>`, `readInvoiceDetail(ctx, invoiceId: string): Promise<InvoiceDetail>`, `readCustomerName(ctx, customerId: string): Promise<string | null>`.
  - Types: `InvoiceFilter`.
  - `DomainContext.internalAdapter` gains `findInvoiceById`, `findInvoiceByNumber`, `findInvoiceItemsByInvoice` and `findPaymentIntentsByInvoice`, and `listInvoices` now takes `InvoiceFilter`.

- [ ] **Step 1: Write the failing test** `packages/studio/tests/domain-reads-invoices.test.ts`:

```ts
import { createSenly } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
/**
 * The invoice reads against a real instance. Invoices and lines are written
 * through `senly.$api`, so numbers, totals, line VAT and event rows are the
 * SDK's own. The lane's part is the filters, the exact-number search, the
 * name it reads from the customer row, the line order and the ISO edge.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

import { invoiceListQuerySchema } from "../src/lanes/domain/contract";
import type {
	InvoiceList,
	InvoiceListQueryInput,
} from "../src/lanes/domain/contract";
import { StudioDomainError } from "../src/lanes/domain/errors";
import { readInvoiceDetail, readInvoices } from "../src/lanes/domain/read";
import type { DomainContext } from "../src/lanes/domain/read";

const skip = integrationUnavailableReason() ?? redisUnavailableReason();

const DAY_MS = 24 * 60 * 60 * 1000;
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

/** One `$api` callable as the suite invokes it. */
type Callable = (context: {
	body?: unknown;
	params?: Record<string, string>;
}) => Promise<unknown>;

type Created = { id: string; number: string };

/** Assert the read rejected, and hand back the error for code assertions. */
const rejection = async (
	run: () => Promise<unknown>,
): Promise<StudioDomainError> => {
	try {
		await run();
	} catch (error) {
		if (error instanceof StudioDomainError) return error;
		throw error;
	}
	throw new Error("expected the read to reject, but it resolved");
};

/** The columns hold the bare uuid, not the prefixed public id. */
const rowId = (publicId: string) => publicId.replace(/^[a-z]+_/, "");

describe.skipIf(skip !== null)(
	"studio domain reads invoices (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let cache: TestRedis;
		let client: Redis;
		let senly: {
			$context: Promise<DomainContext>;
			$api: {
				products: { create: Callable };
				invoices: { create: Callable; finalize: Callable; void: Callable };
				invoiceItems: { create: Callable };
			};
			$queues: Promise<Record<string, { close(): Promise<void> }> | undefined>;
		};
		let ctx: DomainContext;
		let ada = "";
		let bob = "";
		let subscriptionId = "";
		let priceId = "";
		/** The seeded invoices by role, oldest first: send, open, voided, empty. */
		const invoices: Record<string, Created> = {};
		/** The open invoice's payment intents, oldest first. */
		const intents: string[] = [];

		const list = (input: InvoiceListQueryInput): Promise<InvoiceList> =>
			readInvoices(ctx, invoiceListQuerySchema.parse(input));
		const ids = (page: InvoiceList): string[] => page.data.map((row) => row.id);
		const invoice = (role: string): Created => {
			const created = invoices[role];
			if (created === undefined) throw new Error(`no ${role} invoice seeded`);
			return created;
		};

		beforeAll(async () => {
			kit = await createTestDatabase();
			cache = await createTestRedis();

			// The same two switches launchStudio sets before importing the
			// app module: studio mode skips schedulers and env validation.
			process.env.SENLY_STUDIO = "1";
			process.env.NODE_ENV = "development";
			client = new Redis({ host: cache.host, port: cache.port });

			// SAFETY: the instance's public type is `Payment`, which studio
			// never imports; the suite reaches its members structurally.
			senly = createSenly({
				appName: "studio-invoice-reads-test",
				baseURL: "http://127.0.0.1:4983",
				secret: "studio-invoice-reads-test-secret",
				database: kit.pool,
				// SAFETY: bridge ioredis' overloaded signatures onto the
				// adapter's structural client surface, as the core suites do.
				redis: ioRedisAdapter({ client: client as never }),
			} as never) as never;
			ctx = await senly.$context;

			ada = (
				await kit.internalAdapter.createCustomer({
					email: "ada@example.com",
					first_name: "Ada",
					last_name: "Lovelace",
				})
			).id;
			bob = (
				await kit.internalAdapter.createCustomer({ email: "bob@example.com" })
			).id;

			const product = (await senly.$api.products.create({
				body: {
					name: "Consulting",
					tax: 16,
					default_price_data: { unit_amount: 10_000 },
				},
			})) as { default_price: { id: string } };
			priceId = product.default_price.id;

			const create = async (role: string, body: Record<string, unknown>) => {
				invoices[role] = (await senly.$api.invoices.create({
					body,
				})) as Created;
				return invoice(role).id;
			};
			const line = (invoiceId: string, body: Record<string, unknown>) =>
				senly.$api.invoiceItems.create({
					body: { invoice_id: invoiceId, ...body },
				});
			const finalize = (id: string) =>
				senly.$api.invoices.finalize({ params: { id }, body: {} });

			const send = await create("send", {
				customer_id: ada,
				collection_method: "SEND_INVOICE",
				days_until_due: 14,
				description: "Retainer",
			});
			await line(send, {
				description: "Consulting",
				quantity: 2,
				unit_amount: 10_000,
				price_id: priceId,
			});
			await line(send, { description: "Setup", unit_amount: 5_000 });

			const open = await create("open", { customer_id: ada });
			await line(open, { description: "Support", unit_amount: 7_500 });
			await finalize(open);

			const voided = await create("voided", { customer_id: bob });
			await line(voided, {
				description: "Cancelled order",
				unit_amount: 1_000,
			});
			await finalize(voided);
			await senly.$api.invoices.void({ params: { id: voided }, body: {} });

			await create("empty", { customer_id: bob });

			// The filter only needs the column. Linking through the api would
			// need a whole subscription with items.
			const subscription = await kit.pool.query<{ id: string }>(
				`insert into subscriptions
				 (id, customer_id, status, current_period_start, current_period_end, updated_at)
				 values (gen_random_uuid(), $1, 'ACTIVE', now(), now() + interval '30 days', now())
				 returning id`,
				[rowId(ada)],
			);
			subscriptionId = `sub_${subscription.rows[0]?.id ?? ""}`;
			await kit.pool.query(
				`update invoices set subscription_id = $1 where id = $2`,
				[rowId(subscriptionId), rowId(open)],
			);

			// Only `invoices.pay` creates an invoice's intent, and it sends an
			// M-Pesa push, so the rows are inserted as that writer leaves them.
			for (const hoursAgo of [2, 1]) {
				const inserted = await kit.pool.query<{ id: string }>(
					`insert into payment_intents
					 (id, customer_id, invoice_id, amount, currency, phone_number,
					  payment_provider, status, created_at, updated_at)
					 values (gen_random_uuid(), $1, $2, 7500, 'KES', '+254700000001',
					  'DARAJA', 'REQUIRES_CONFIRMATION', now() - make_interval(hours => $3), now())
					 returning id`,
					[rowId(ada), rowId(open), hoursAgo],
				);
				intents.push(`pi_${inserted.rows[0]?.id ?? ""}`);
			}
		}, 240_000);

		afterAll(async () => {
			// BullMQ queues hold ioredis connections; close them or the suite
			// hangs after the last assertion.
			const queues = await senly?.$queues;
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			client?.disconnect();
			await cache?.teardown();
			await kit?.teardown();
		});

		it("lists newest first, naming each customer from its own row", async () => {
			const page = await list({});

			expect(ids(page)).toEqual([
				invoice("empty").id,
				invoice("voided").id,
				invoice("open").id,
				invoice("send").id,
			]);
			expect(page.hasMore).toBe(false);
			expect(page.data.map((row) => [row.status, row.customerName])).toEqual([
				["DRAFT", "bob"],
				["VOID", "bob"],
				["OPEN", "Ada Lovelace"],
				["DRAFT", "Ada Lovelace"],
			]);
			expect(page.data[2]).toMatchObject({
				number: invoice("open").number,
				customerId: ada,
				collectionMethod: "CHARGE_AUTOMATICALLY",
				currency: "KES",
				total: 7_500,
				amountDue: 7_500,
				dueDate: null,
			});
			expect(page.data[3]?.createdAt).toMatch(ISO);

			// The api leaves the snapshot column empty, so the name above can
			// only have come from the customer row.
			const snapshot = await kit.pool.query<{ customer_name: string | null }>(
				`select customer_name from invoices where id = $1`,
				[rowId(invoice("send").id)],
			);
			expect(snapshot.rows).toEqual([{ customer_name: null }]);
		});

		it("filters on status, customer and subscription", async () => {
			expect(ids(await list({ status: "OPEN" }))).toEqual([invoice("open").id]);
			expect(ids(await list({ status: "DRAFT" }))).toEqual([
				invoice("empty").id,
				invoice("send").id,
			]);
			expect(ids(await list({ customer: bob }))).toEqual([
				invoice("empty").id,
				invoice("voided").id,
			]);
			expect(ids(await list({ subscription: subscriptionId }))).toEqual([
				invoice("open").id,
			]);
		});

		it("walks every invoice once across pages", async () => {
			const first = await list({ limit: 3 });
			expect(first.hasMore).toBe(true);
			const second = await list({
				limit: 3,
				startingAfter: first.data[2]?.id,
			});
			expect(second.hasMore).toBe(false);
			expect([...ids(first), ...ids(second)]).toEqual([
				invoice("empty").id,
				invoice("voided").id,
				invoice("open").id,
				invoice("send").id,
			]);
		});

		it("finds one invoice by its exact number, in any case", async () => {
			const { number, id } = invoice("open");
			expect(ids(await list({ number }))).toEqual([id]);
			expect(ids(await list({ number: number.toLowerCase() }))).toEqual([id]);
			expect(await list({ number: "INV-00000000" })).toEqual({
				data: [],
				hasMore: false,
			});
			// The list's other filters still apply to the one row.
			expect((await list({ number, status: "DRAFT" })).data).toEqual([]);
			expect((await list({ number, customer: bob })).data).toEqual([]);
			expect(ids(await list({ number, subscription: subscriptionId }))).toEqual(
				[id],
			);
		});

		it("details a draft with its lines in the order added and its totals", async () => {
			const detail = await readInvoiceDetail(ctx, invoice("send").id);

			expect(detail.invoice).toMatchObject({
				id: invoice("send").id,
				number: invoice("send").number,
				status: "DRAFT",
				collectionMethod: "SEND_INVOICE",
				customerId: ada,
				customerName: "Ada Lovelace",
				description: "Retainer",
				subscriptionId: null,
				subtotal: 25_000,
				tax: 3_200,
				discount: 0,
				total: 28_200,
				amountPaid: 0,
				amountDue: 28_200,
				daysUntilDue: 14,
				finalizedAt: null,
			});
			expect(
				Date.parse(detail.invoice.dueDate ?? "") -
					Date.parse(detail.invoice.createdAt),
			).toBe(14 * DAY_MS);
			expect(
				detail.lines.map((line) => [
					line.description,
					line.quantity,
					line.unitAmount,
					line.amount,
					line.taxAmount,
					line.priceId,
				]),
			).toEqual([
				["Consulting", 2, 10_000, 20_000, 3_200, priceId],
				["Setup", 1, 5_000, 5_000, 0, null],
			]);
			expect(detail.lines[0]?.id).toMatch(/^il_\d+$/);
			expect(detail.paymentIntents).toEqual([]);
			expect(detail.timeline.map((event) => event.type)).toContain(
				"invoice.created",
			);
		});

		it("details a finalized invoice with its intents newest first", async () => {
			const detail = await readInvoiceDetail(ctx, invoice("open").id);

			expect(detail.invoice).toMatchObject({
				status: "OPEN",
				subscriptionId,
				daysUntilDue: null,
				total: 7_500,
			});
			expect(detail.invoice.finalizedAt).toMatch(ISO);
			expect(detail.paymentIntents.map((intent) => intent.id)).toEqual([
				intents[1],
				intents[0],
			]);
			expect(detail.timeline.map((event) => event.type)).toEqual(
				expect.arrayContaining(["invoice.created", "invoice.finalized"]),
			);
		});

		it("rejects a malformed and a missing id as unknown_invoice", async () => {
			for (const id of [
				"in_nope",
				"in_00000000-0000-4000-8000-000000000000",
				invoice("open").number,
			]) {
				const failure = await rejection(() => readInvoiceDetail(ctx, id));
				expect(failure.code, id).toBe("unknown_invoice");
			}
		});
	},
);
```

- [ ] **Step 2: Run the test and confirm it fails.** Start the Docker-backed harness the other domain suites use, then run:

`cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-reads-invoices.test.ts`
Expected: FAIL (`readInvoices is not a function`), with 0 skipped. A skipped suite means Docker or Redis is unavailable, and that does not count as a red run.

- [ ] **Step 3: Add the value imports** to `read.ts:11-27`: `invoiceIdSchema` (alphabetical, after `eventIdSchema`). Add the type imports `InvoiceDetail`, `InvoiceList` and `InvoiceListQuery` to the `import type` block.

- [ ] **Step 4: Add the filter type** after `SdkList` (`read.ts:380`):

```ts
/** The filters the SDK's `listInvoices` accepts, all as public ids. */
export type InvoiceFilter = {
	customer_id?: string;
	subscription_id?: string;
	status?: string;
};
```

- [ ] **Step 5: Widen `listInvoices` and add the finders** in `DomainContext.internalAdapter`. First replace `read.ts:537-542` with:

```ts
		listInvoices(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: InvoiceFilter,
		): Promise<SdkList<SdkInvoice>>;
```

Then insert after `listDiscountRedemptions` (`read.ts:634-639`):

```ts
		findInvoiceById(invoiceId: string): Promise<SdkInvoice | null>;
		findInvoiceByNumber(number: string): Promise<SdkInvoice | null>;
		findInvoiceItemsByInvoice(invoiceId: string): Promise<SdkInvoiceLine[]>;
		findPaymentIntentsByInvoice(
			invoiceId: string,
		): Promise<SdkPaymentIntentFull[]>;
```

- [ ] **Step 6: Implement the reads**, appended at the end of `read.ts` (after `readDiscountDetail`, `:2214-2255`):

```ts
/** The SDK's invoice prefix, sliced the way {@link CUSTOMER_ID_PREFIX} is. */
const INVOICE_ID_PREFIX = "in_";

/** A line's row number: `il_<n>` counts up from the first line added. */
const lineNumber = (lineId: string): number =>
	Number(lineId.slice("il_".length));

/** Public ids match whatever case the caller typed the uuid in. */
const sameId = (stored: string | null, wanted: string): boolean =>
	stored !== null && stored.toLowerCase() === wanted.toLowerCase();

/** The customer's display name, or null when the row is gone. */
export const readCustomerName = async (
	ctx: DomainContext,
	customerId: string,
): Promise<string | null> => {
	const customer = await ctx.internalAdapter.findCustomerById(customerId);
	return customer === null ? null : customerDisplayName(customer);
};

/** A page of invoices with their customers named: one customer read a page. */
const toInvoiceSummaries = async (
	ctx: DomainContext,
	invoices: SdkInvoice[],
): Promise<InvoiceSummary[]> => {
	const customerIds = [
		...new Set(invoices.map((invoice) => invoice.customer_id)),
	];
	const customers =
		customerIds.length === 0
			? []
			: await ctx.internalAdapter.findCustomersByIds(
					customerIds.map((id) => id.slice(CUSTOMER_ID_PREFIX.length)),
				);
	const names = new Map(
		customers.map((customer) => [customer.id, customerDisplayName(customer)]),
	);
	return invoices.map((invoice) =>
		toInvoiceSummary(invoice, names.get(invoice.customer_id) ?? null),
	);
};

/**
 * The number search: one exact lookup, so at most one row and never a next
 * page. The list's other filters still apply to that row, so a number under
 * a filter it does not match is a miss like any other.
 */
const readInvoiceByNumber = async (
	ctx: DomainContext,
	query: InvoiceListQuery,
	number: string,
): Promise<InvoiceList> => {
	const invoice = await ctx.internalAdapter.findInvoiceByNumber(number);
	const matches =
		invoice !== null &&
		(query.status === undefined || invoice.status === query.status) &&
		(query.customer === undefined ||
			sameId(invoice.customer_id, query.customer)) &&
		(query.subscription === undefined ||
			sameId(invoice.subscription_id, query.subscription));
	return {
		data: matches ? await toInvoiceSummaries(ctx, [invoice]) : [],
		hasMore: false,
	};
};

/** One page of invoices, filtered and cursor-walked by the SDK. */
export const readInvoices = async (
	ctx: DomainContext,
	query: InvoiceListQuery,
): Promise<InvoiceList> => {
	if (query.number !== undefined) {
		return readInvoiceByNumber(ctx, query, query.number);
	}

	const where: InvoiceFilter = {};
	if (query.status !== undefined) where.status = query.status;
	if (query.customer !== undefined) where.customer_id = query.customer;
	if (query.subscription !== undefined) {
		where.subscription_id = query.subscription;
	}

	const page = await ctx.internalAdapter.listInvoices(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
	);

	return {
		data: await toInvoiceSummaries(ctx, page.data),
		hasMore: page.has_more,
	};
};

/**
 * One invoice with every line, its newest payment intents and its timeline.
 * Lines come from the item finder, not the invoice's embedded `lines`, which
 * carry no VAT or discount.
 */
export const readInvoiceDetail = async (
	ctx: DomainContext,
	invoiceId: string,
): Promise<InvoiceDetail> => {
	if (!invoiceIdSchema.safeParse(invoiceId).success) {
		throw new StudioDomainError(
			"unknown_invoice",
			`"${invoiceId}" is not an invoice id.`,
		);
	}

	const physicalId = invoiceId.slice(INVOICE_ID_PREFIX.length);
	const invoice = await ctx.internalAdapter.findInvoiceById(physicalId);
	if (invoice === null) {
		throw new StudioDomainError(
			"unknown_invoice",
			`no invoice "${invoiceId}" on this instance.`,
		);
	}

	const [customerName, lines, intents, events] = await Promise.all([
		readCustomerName(ctx, invoice.customer_id),
		ctx.internalAdapter.findInvoiceItemsByInvoice(physicalId),
		ctx.internalAdapter.findPaymentIntentsByInvoice(physicalId),
		ctx.internalAdapter.listEvents(DETAIL_RELATED_LIMIT, undefined, undefined, {
			object_type: "invoice",
			object_id: physicalId,
		}),
	]);

	return {
		invoice: toInvoiceFull(invoice, customerName),
		// The finder answers in no stated order.
		lines: [...lines]
			.sort((a, b) => lineNumber(a.id) - lineNumber(b.id))
			.map(toInvoiceLine),
		paymentIntents: [...intents]
			.sort((a, b) => b.created_at - a.created_at)
			.slice(0, DETAIL_RELATED_LIMIT)
			.map(toPaymentIntentSummary),
		timeline: events.data.map(toEventSummary),
	};
};
```

- [ ] **Step 7: Run the test and confirm it passes**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-reads-invoices.test.ts tests/domain-lane.test.ts`
Expected: PASS, 7 new tests plus the existing `domain-lane.test.ts` (its customer detail still reads invoices through the widened `listInvoices`), 0 skipped.

- [ ] **Step 8: Type-check**

Run: `bunx tsc -p packages/studio/tsconfig.json --noEmit && bunx tsc -p packages/studio/tsconfig.tests.json --noEmit`
Expected: exit 0.

- [ ] **Step 9: Format and commit**

```bash
bunx oxfmt packages/studio/src/lanes/domain/read.ts packages/studio/tests/domain-reads-invoices.test.ts
git add packages/studio/src/lanes/domain/read.ts packages/studio/tests/domain-reads-invoices.test.ts
git commit -m "feat(studio): read invoices with their lines and payments" -m "Invoices list with the SDK's status, customer and subscription filters, plus an exact number search that respects them. Names come from the customer row because API-created invoices leave the snapshot columns empty, and lines come from the item finder because the embedded ones carry no VAT."
```

---

### Task C4: Invoice writes

**Files:**

- Modify: `packages/studio/src/lanes/domain/write.ts:10-46` (imports), `:59-86` (`DomainWriteCallables`), append after `:693`
- Modify (add the two new namespaces to each fake `DomainWriteCallables` literal):
  - `packages/studio/tests/domain-lane.test.ts:926-936`
  - `domain-phase3-contract.test.ts:337`
  - `domain-routes-catalog.test.ts:441` and `:721-725`
  - `domain-writes-catalog.test.ts:192`, `:237` and `:261-265`
- Test: `packages/studio/tests/domain-writes-invoices.test.ts` (create; a pure half, and a Docker half that needs PR A merged)

**Interfaces:**

- Consumes:
  - C1: `invoiceIdSchema`, `invoiceLineIdSchema`, `invoiceCreateInputSchema`, `invoiceUpdateInputSchema`, `invoiceLineCreateInputSchema`, `invoiceLineUpdateInputSchema`, `InvoiceSummary`, `InvoiceLine`, `InvoiceLineDeleted`.
  - C2: `SdkInvoice`, `SdkInvoiceLine`, `toInvoiceSummary`, `toInvoiceLine`, `toInvoiceDomainError`.
  - Existing: `recodeNotFound`, `invalidInput`, `hasId`, `deletedFrom`.
- Produces (C5 imports these):
  - `DomainWriteCallables` gains `invoices: { create; update; finalize; void; markUncollectible }` and `invoiceItems: { create; retrieve; update; delete }`, each a `DomainWriteCallable`.
  - `type CustomerNameOf = (customerId: string) => Promise<string | null>`.
  - Invoice writes: `createInvoice(api, input: unknown, nameOf): Promise<InvoiceSummary>`, `updateInvoice(api, invoiceId, patch: unknown, nameOf)`, `finalizeInvoice(api, invoiceId, nameOf)`, `voidInvoice(api, invoiceId, nameOf)`, `markInvoiceUncollectible(api, invoiceId, nameOf)`.
  - Line writes: `createInvoiceLine(api, invoiceId, input: unknown): Promise<InvoiceLine>`, `updateInvoiceLine(api, invoiceId, lineId, patch: unknown): Promise<InvoiceLine>`, `deleteInvoiceLine(api, invoiceId, lineId): Promise<InvoiceLineDeleted>`.

Rules the code follows (all grounded in the SDK routes):

- The invoice routes read `:id` with no params schema (`routes/invoices/index.ts`), so a malformed id would reach a uuid comparison. The lane refuses it first with `unknown_invoice`.
- Finalize validates a body object (`invoiceFinalizeRequestSchema`), so every status action sends `body: {}`. `auto_advance` stays unset, which is a spec non-goal.
- The item routes address a line by its own id only (`/invoice_line_items/:id`). The lane checks through `invoiceItems.retrieve` that the line belongs to the invoice in the path before updating or deleting it.
- The name for `createInvoice` is read before the write. Once the draft exists, a failed name read must not look like a failed create, or the caller would retry and create a duplicate. The other writes read the name after the write, because only the answer names the customer. A retry after a failed read repeats an edit, or meets `invoice_status_changed`, and both are harmless.

- [ ] **Step 1: Write the failing test** `packages/studio/tests/domain-writes-invoices.test.ts`:

```ts
/**
 * The invoice and line writes.
 *
 * The pure half pins the lane's own edges: what it refuses before any
 * callable, which invoice id a line create sends, the ownership check that
 * keeps one invoice's path off another's line, whose name an answer carries,
 * and how a missing customer or invoice is reported. The Docker half runs
 * the app's real `$api` against PostgreSQL and Redis. What it asserts is
 * SDK behaviour the pages build on: evented, audited creates, totals
 * recalculated on every line write, the draft-only guards and the state
 * machine's refusals, each in the lane's own code.
 */
import { createSenly } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

import { StudioDomainError } from "../src/lanes/domain/errors";
import { readCustomerName } from "../src/lanes/domain/read";
import type { DomainContext } from "../src/lanes/domain/read";
import {
	createInvoice,
	createInvoiceLine,
	createProduct,
	deleteInvoiceLine,
	finalizeInvoice,
	markInvoiceUncollectible,
	updateInvoice,
	updateInvoiceLine,
	voidInvoice,
} from "../src/lanes/domain/write";
import type {
	CustomerNameOf,
	DomainWriteCallable,
	DomainWriteCallables,
} from "../src/lanes/domain/write";

const INVOICE_ID = "in_0199a0a0-0000-7000-8000-000000000010";
const OTHER_INVOICE_ID = "in_0199a0a0-0000-7000-8000-000000000011";
const CUSTOMER_ID = "cus_0199a0a0-0000-7000-8000-000000000012";
const LINE_ID = "il_42";
const DAY_MS = 24 * 60 * 60 * 1000;

/** An invoice as the callable answers it. The snapshot name is stale on purpose. */
const sdkInvoice = {
	id: INVOICE_ID,
	object: "invoice",
	number: "INV-0000ABCD",
	customer_id: CUSTOMER_ID,
	customer_name: "Old snapshot",
	subscription_id: null,
	status: "DRAFT",
	collection_method: "CHARGE_AUTOMATICALLY",
	currency: "KES",
	subtotal: 0,
	tax: 0,
	discount: 0,
	total: 0,
	amount_paid: 0,
	amount_due: 0,
	description: null,
	period: { start: null, end: null },
	due_date: null,
	finalized_at: null,
	paid_at: null,
	voided_at: null,
	marked_uncollectible_at: null,
	lines: [],
	created_at: 1_700_000_000,
};

/** A line as the item callables answer it. */
const sdkLine = {
	id: LINE_ID,
	object: "invoice_item",
	invoice_id: INVOICE_ID,
	price_id: null,
	description: "Setup",
	quantity: 1,
	unit_amount: 5_000,
	amount: 5_000,
	discount_amount: 0,
	tax_amount: 0,
	currency: "KES",
	invoice_period_start: null,
	invoice_period_end: null,
	metadata: {},
	created_at: 1_700_000_000,
};

/** An `ApiError` as the SDK throws it, wrapped one link deep. */
const apiError = (
	statusCode: number,
	errorCode: string,
	message: string,
): Error =>
	Object.assign(new Error(message), {
		name: "ENDPOINT_ERROR",
		cause: Object.assign(new Error(message), { statusCode, errorCode }),
	});

const rejection = async (
	pending: Promise<unknown>,
): Promise<StudioDomainError> => {
	try {
		await pending;
	} catch (error) {
		if (error instanceof StudioDomainError) return error;
		throw error;
	}
	throw new Error("expected the write to reject, but it resolved");
};

const refuse: DomainWriteCallable = async () => {
	throw new Error("not under test here");
};

type InvoiceStep =
	| "invoices.create"
	| "invoices.update"
	| "invoices.finalize"
	| "invoices.void"
	| "invoices.markUncollectible"
	| "invoiceItems.create"
	| "invoiceItems.retrieve"
	| "invoiceItems.update"
	| "invoiceItems.delete";

/**
 * A callable tree whose invoice and line callables record each call in order
 * and answer from `answers`. A step with no answer fails the case.
 */
const invoiceApi = (
	answers: Partial<Record<InvoiceStep, DomainWriteCallable>>,
) => {
	const calls: Array<{
		op: InvoiceStep;
		context: Parameters<DomainWriteCallable>[0];
	}> = [];
	const record =
		(op: InvoiceStep): DomainWriteCallable =>
		async (context) => {
			calls.push({ op, context });
			const answer = answers[op];
			if (answer === undefined) throw new Error(`${op} was not expected`);
			return answer(context);
		};
	const api: DomainWriteCallables = {
		customers: { create: refuse, update: refuse, delete: refuse },
		webhookDeliveries: { replay: refuse },
		products: { create: refuse, update: refuse, delete: refuse },
		prices: {
			create: refuse,
			update: refuse,
			archive: refuse,
			tiers: { create: refuse },
		},
		discounts: { create: refuse, update: refuse, delete: refuse },
		invoices: {
			create: record("invoices.create"),
			update: record("invoices.update"),
			finalize: record("invoices.finalize"),
			void: record("invoices.void"),
			markUncollectible: record("invoices.markUncollectible"),
		},
		invoiceItems: {
			create: record("invoiceItems.create"),
			retrieve: record("invoiceItems.retrieve"),
			update: record("invoiceItems.update"),
			delete: record("invoiceItems.delete"),
		},
	};
	return { api, calls, ops: () => calls.map((call) => call.op) };
};

/** A name reader that records who it was asked about. */
const names = () => {
	const asked: string[] = [];
	const nameOf: CustomerNameOf = async (customerId) => {
		asked.push(customerId);
		return "Ada Lovelace";
	};
	return { nameOf, asked };
};

describe("invoice writes without an instance", () => {
	it("refuses a send-invoice draft without days before reading or writing", async () => {
		const { api, calls } = invoiceApi({});
		const { nameOf, asked } = names();

		const error = await rejection(
			createInvoice(
				api,
				{ customer_id: CUSTOMER_ID, collection_method: "SEND_INVOICE" },
				nameOf,
			),
		);

		expect(error.code).toBe("invalid_input");
		expect(calls).toEqual([]);
		expect(asked).toEqual([]);
	});

	it("names the created draft from the customer row, not the snapshot", async () => {
		const { api } = invoiceApi({ "invoices.create": async () => sdkInvoice });
		const { nameOf, asked } = names();

		const created = await createInvoice(
			api,
			{ customer_id: CUSTOMER_ID },
			nameOf,
		);

		expect(created).toMatchObject({
			id: INVOICE_ID,
			status: "DRAFT",
			customerName: "Ada Lovelace",
			createdAt: "2023-11-14T22:13:20.000Z",
		});
		expect(asked).toEqual([CUSTOMER_ID]);
	});

	it("reports a missing customer as the payload's fault, in the api's words", async () => {
		const sentence = `No customer found with id: '${CUSTOMER_ID}'`;
		const { api } = invoiceApi({
			"invoices.create": async () => {
				throw apiError(404, "CUSTOMER_NOT_FOUND", sentence);
			},
		});

		const error = await rejection(
			createInvoice(api, { customer_id: CUSTOMER_ID }, names().nameOf),
		);

		expect(error.code).toBe("invalid_input");
		expect(error.message).toBe(sentence);
	});

	it("refuses a malformed invoice id without calling the api", async () => {
		const { api, calls } = invoiceApi({});
		const { nameOf } = names();

		for (const pending of [
			updateInvoice(api, "in_nope", { description: "x" }, nameOf),
			finalizeInvoice(api, "in_nope", nameOf),
			voidInvoice(api, "in_nope", nameOf),
			markInvoiceUncollectible(api, "in_nope", nameOf),
			createInvoiceLine(api, "in_nope", {
				description: "Setup",
				unit_amount: 1,
			}),
		]) {
			expect((await rejection(pending)).code).toBe("unknown_invoice");
		}
		expect(calls).toEqual([]);
	});

	it("finalizes with an empty body object and reports an empty draft", async () => {
		const sentence = `Invoice '${INVOICE_ID}' has no line items. Add at least one before finalizing.`;
		const { api, calls } = invoiceApi({
			"invoices.finalize": async () => {
				throw apiError(400, "INVOICE_NO_LINE_ITEMS", sentence);
			},
		});

		const error = await rejection(
			finalizeInvoice(api, INVOICE_ID, names().nameOf),
		);

		expect(error.code).toBe("invoice_has_no_lines");
		expect(error.message).toBe(sentence);
		expect(calls[0]?.context).toEqual({
			params: { id: INVOICE_ID },
			body: {},
		});
	});

	it("sends the path's invoice id, whatever the body says", async () => {
		const { api, calls } = invoiceApi({
			"invoiceItems.create": async () => sdkLine,
		});

		const line = await createInvoiceLine(api, INVOICE_ID, {
			invoice_id: OTHER_INVOICE_ID,
			description: "Setup",
			unit_amount: 5_000,
		});

		expect(line).toMatchObject({ id: LINE_ID, amount: 5_000, taxAmount: 0 });
		expect(calls[0]?.context.body).toMatchObject({ invoice_id: INVOICE_ID });
	});

	it("reports a line create on a missing invoice as the invoice, a bad price as the payload", async () => {
		const missingInvoice = invoiceApi({
			"invoiceItems.create": async () => {
				throw apiError(
					404,
					"INVOICE_ITEM_NOT_FOUND",
					"Invoice 0199a0a0 not found",
				);
			},
		});
		const input = { description: "Setup", unit_amount: 1 };
		expect(
			(
				await rejection(
					createInvoiceLine(missingInvoice.api, INVOICE_ID, input),
				)
			).code,
		).toBe("unknown_invoice");

		const missingPrice = invoiceApi({
			"invoiceItems.create": async () => {
				throw apiError(404, "PRICE_NOT_FOUND", "Price 'price_x' not found");
			},
		});
		expect(
			(await rejection(createInvoiceLine(missingPrice.api, INVOICE_ID, input)))
				.code,
		).toBe("invalid_input");
	});

	it("refuses a line that sits on another invoice before writing it", async () => {
		const { api, ops } = invoiceApi({
			"invoiceItems.retrieve": async () => ({
				...sdkLine,
				invoice_id: OTHER_INVOICE_ID,
			}),
		});

		for (const pending of [
			updateInvoiceLine(api, INVOICE_ID, LINE_ID, { quantity: 2 }),
			deleteInvoiceLine(api, INVOICE_ID, LINE_ID),
		]) {
			expect((await rejection(pending)).code).toBe("unknown_invoice_line");
		}
		expect(ops()).toEqual(["invoiceItems.retrieve", "invoiceItems.retrieve"]);
	});

	it("refuses a malformed line id and a line that is gone", async () => {
		const gone = invoiceApi({
			"invoiceItems.retrieve": async () => {
				throw apiError(
					404,
					"INVOICE_ITEM_NOT_FOUND",
					"Invoice item il_9 not found",
				);
			},
		});

		expect(
			(await rejection(deleteInvoiceLine(gone.api, INVOICE_ID, "il_x"))).code,
		).toBe("unknown_invoice_line");
		expect(gone.calls).toEqual([]);
		expect(
			(await rejection(deleteInvoiceLine(gone.api, INVOICE_ID, "il_9"))).code,
		).toBe("unknown_invoice_line");
	});

	it("refuses to put an answer that is not an invoice or a line on the wire", async () => {
		const notOne = async () => ({ object: "list", data: [] });
		const { api } = invoiceApi({
			"invoices.update": notOne,
			"invoiceItems.create": notOne,
		});

		for (const pending of [
			updateInvoice(api, INVOICE_ID, { description: "x" }, names().nameOf),
			createInvoiceLine(api, INVOICE_ID, {
				description: "Setup",
				unit_amount: 1,
			}),
		]) {
			expect((await rejection(pending)).code).toBe("write_failed");
		}
	});
});

const writeSkip = integrationUnavailableReason() ?? redisUnavailableReason();

describe.skipIf(writeSkip !== null)(
	"invoice writes (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let cache: TestRedis;
		let client: Redis;
		/**
		 * The app's own instance, booted as a user's would be: the totals, the
		 * guards and the refusals asserted below are the SDK's, not the lane's.
		 */
		let senly: {
			$context: Promise<DomainContext>;
			$api: DomainWriteCallables;
			$queues: Promise<Record<string, { close(): Promise<void> }> | undefined>;
		};
		let nameOf: CustomerNameOf;
		let ada = "";
		let priceId = "";

		/** The columns hold the bare uuid, not the prefixed public id. */
		const rowId = (publicId: string) => publicId.replace(/^[a-z]+_/, "");

		const totals = async (invoiceId: string) =>
			(
				await kit.pool.query<{
					subtotal: number;
					tax: number;
					total: number;
					amount_due: number;
				}>(
					`select subtotal, tax, total, amount_due from invoices where id = $1`,
					[rowId(invoiceId)],
				)
			).rows[0];

		const draft = (body: Record<string, unknown> = {}) =>
			createInvoice(senly.$api, { customer_id: ada, ...body }, nameOf);

		beforeAll(async () => {
			kit = await createTestDatabase();
			cache = await createTestRedis();

			// The same two switches launchStudio sets before importing the
			// app module: studio mode skips schedulers and env validation.
			process.env.SENLY_STUDIO = "1";
			process.env.NODE_ENV = "development";
			client = new Redis({ host: cache.host, port: cache.port });

			// SAFETY: the instance's public type is `Payment`, which studio
			// never imports; the suite reaches the members it needs
			// structurally, as the lane and the connector do.
			senly = createSenly({
				appName: "studio-invoice-writes-test",
				baseURL: "http://127.0.0.1:4983",
				secret: "studio-invoice-writes-test-secret",
				database: kit.pool,
				// SAFETY: bridge ioredis' overloaded signatures onto the
				// adapter's structural client surface, as the core suites do.
				redis: ioRedisAdapter({ client: client as never }),
			} as never) as never;

			const ctx = await senly.$context;
			nameOf = (customerId) => readCustomerName(ctx, customerId);

			ada = (
				await kit.internalAdapter.createCustomer({
					email: "ada@example.com",
					first_name: "Ada",
					last_name: "Lovelace",
				})
			).id;
			const product = await createProduct(senly.$api, {
				name: "Consulting",
				tax: 16,
				default_price_data: { unit_amount: 10_000 },
			});
			priceId = product.defaultPrice?.id ?? "";
		}, 240_000);

		afterAll(async () => {
			// BullMQ queues hold ioredis connections; close them or the suite
			// hangs after the last assertion.
			const queues = await senly?.$queues;
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			client?.disconnect();
			await cache?.teardown();
			await kit?.teardown();
		});

		it("creates a send-invoice draft due in its days, evented and audited", async () => {
			const created = await draft({
				collection_method: "SEND_INVOICE",
				days_until_due: 14,
			});

			expect(created).toMatchObject({
				id: expect.stringMatching(/^in_[0-9a-f-]{36}$/i),
				status: "DRAFT",
				customerName: "Ada Lovelace",
				total: 0,
			});
			expect(
				Date.parse(created.dueDate ?? "") - Date.parse(created.createdAt),
			).toBe(14 * DAY_MS);

			const events = await kit.pool.query<{ type: string }>(
				`select "type" from "events" where "object_id" = $1`,
				[rowId(created.id)],
			);
			expect(events.rows.map((row) => row.type)).toEqual(["invoice.created"]);
			const audit = await kit.pool.query<{ action: string }>(
				`select "action" from "audit_logs" where "object_id" = $1`,
				[rowId(created.id)],
			);
			expect(audit.rows.map((row) => row.action)).toEqual(["CREATE"]);
		});

		it("recalculates the draft's totals on every line write", async () => {
			const created = await draft();

			const taxed = await createInvoiceLine(senly.$api, created.id, {
				description: "Consulting",
				quantity: 2,
				unit_amount: 10_000,
				price_id: priceId,
			});
			expect(taxed).toMatchObject({
				amount: 20_000,
				taxAmount: 3_200,
				priceId,
			});
			const setup = await createInvoiceLine(senly.$api, created.id, {
				description: "Setup",
				unit_amount: 5_000,
			});
			expect(setup.taxAmount).toBe(0);
			expect(await totals(created.id)).toEqual({
				subtotal: 25_000,
				tax: 3_200,
				total: 28_200,
				amount_due: 28_200,
			});

			expect(
				await updateInvoiceLine(senly.$api, created.id, setup.id, {
					quantity: 2,
				}),
			).toMatchObject({ amount: 10_000 });
			expect(await totals(created.id)).toEqual({
				subtotal: 30_000,
				tax: 3_200,
				total: 33_200,
				amount_due: 33_200,
			});

			expect(await deleteInvoiceLine(senly.$api, created.id, taxed.id)).toEqual(
				{ id: taxed.id, deleted: true },
			);
			expect(await totals(created.id)).toEqual({
				subtotal: 10_000,
				tax: 0,
				total: 10_000,
				amount_due: 10_000,
			});
		});

		it("refuses a line whose price does not exist, in the api's words", async () => {
			const created = await draft();
			const missing = "price_00000000-0000-4000-8000-000000000000";

			const error = await rejection(
				createInvoiceLine(senly.$api, created.id, {
					description: "Ghost",
					unit_amount: 100,
					price_id: missing,
				}),
			);

			expect(error.code).toBe("invalid_input");
			expect(error.message).toBe(`Price '${missing}' not found`);
		});

		it("guards every draft-only write once the invoice is finalized", async () => {
			const created = await draft();
			expect(
				(await rejection(finalizeInvoice(senly.$api, created.id, nameOf))).code,
			).toBe("invoice_has_no_lines");

			const line = await createInvoiceLine(senly.$api, created.id, {
				description: "Support",
				unit_amount: 7_500,
			});
			expect(
				await finalizeInvoice(senly.$api, created.id, nameOf),
			).toMatchObject({ status: "OPEN", amountDue: 7_500 });

			for (const pending of [
				updateInvoice(senly.$api, created.id, { description: "Late" }, nameOf),
				createInvoiceLine(senly.$api, created.id, {
					description: "Late",
					unit_amount: 1,
				}),
				updateInvoiceLine(senly.$api, created.id, line.id, { quantity: 3 }),
				deleteInvoiceLine(senly.$api, created.id, line.id),
			]) {
				expect((await rejection(pending)).code).toBe("invoice_not_draft");
			}
			expect(await totals(created.id)).toEqual({
				subtotal: 7_500,
				tax: 0,
				total: 7_500,
				amount_due: 7_500,
			});

			expect(
				(await rejection(finalizeInvoice(senly.$api, created.id, nameOf))).code,
			).toBe("invoice_status_changed");
		});

		it("marks an open invoice uncollectible, then refuses to void it", async () => {
			const created = await draft();
			await createInvoiceLine(senly.$api, created.id, {
				description: "Support",
				unit_amount: 7_500,
			});
			await finalizeInvoice(senly.$api, created.id, nameOf);

			expect(
				await markInvoiceUncollectible(senly.$api, created.id, nameOf),
			).toMatchObject({ status: "UNCOLLECTIBLE" });
			expect(
				(await rejection(voidInvoice(senly.$api, created.id, nameOf))).code,
			).toBe("invoice_status_changed");

			const events = await kit.pool.query<{ type: string }>(
				`select "type" from "events" where "object_id" = $1`,
				[rowId(created.id)],
			);
			expect(events.rows.map((row) => row.type)).toEqual(
				expect.arrayContaining([
					"invoice.created",
					"invoice.finalized",
					"invoice.marked_uncollectible",
				]),
			);
		});

		it("voids a draft, and refuses to mark a draft uncollectible", async () => {
			const created = await draft();

			expect(
				(
					await rejection(
						markInvoiceUncollectible(senly.$api, created.id, nameOf),
					)
				).code,
			).toBe("invoice_status_changed");
			expect(await voidInvoice(senly.$api, created.id, nameOf)).toMatchObject({
				status: "VOID",
			});
		});

		it("moves a send-invoice draft's due date when its days change", async () => {
			const created = await draft({
				collection_method: "SEND_INVOICE",
				days_until_due: 14,
			});

			const updated = await updateInvoice(
				senly.$api,
				created.id,
				{ days_until_due: 30 },
				nameOf,
			);

			expect(
				Date.parse(updated.dueDate ?? "") - Date.parse(updated.createdAt),
			).toBe(30 * DAY_MS);
		});

		it("refuses to touch a line through another invoice's path", async () => {
			const owner = await draft();
			const other = await draft();
			const line = await createInvoiceLine(senly.$api, owner.id, {
				description: "Owned",
				unit_amount: 2_000,
			});

			for (const pending of [
				updateInvoiceLine(senly.$api, other.id, line.id, { quantity: 5 }),
				deleteInvoiceLine(senly.$api, other.id, line.id),
			]) {
				expect((await rejection(pending)).code).toBe("unknown_invoice_line");
			}
			const rows = await kit.pool.query<{ quantity: number }>(
				`select quantity from invoice_line_items where invoice_id = $1`,
				[rowId(owner.id)],
			);
			expect(rows.rows).toEqual([{ quantity: 1 }]);
		});
	},
);
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-writes-invoices.test.ts`
Expected: FAIL. `createInvoice` and the other write imports are not exported.

- [ ] **Step 3: Extend the callable tree.** Add these two members after `discounts` (`write.ts:81-85`), before the closing `};` at `:86`:

```ts
	invoices: {
		create: DomainWriteCallable;
		update: DomainWriteCallable;
		finalize: DomainWriteCallable;
		void: DomainWriteCallable;
		markUncollectible: DomainWriteCallable;
	};
	invoiceItems: {
		create: DomainWriteCallable;
		retrieve: DomainWriteCallable;
		update: DomainWriteCallable;
		delete: DomainWriteCallable;
	};
```

- [ ] **Step 4: Update the imports** in `write.ts:10-46`. Add these values to the `./contract` value import: `invoiceCreateInputSchema`, `invoiceIdSchema`, `invoiceLineCreateInputSchema`, `invoiceLineIdSchema`, `invoiceLineUpdateInputSchema`, `invoiceUpdateInputSchema`. Add these to the `./contract` type import: `InvoiceLine`, `InvoiceLineDeleted`, `InvoiceSummary`. Change the `./errors` import to `import { StudioDomainError, toDomainError, toInvoiceDomainError } from "./errors";`. Add `toInvoiceLine` and `toInvoiceSummary` to the `./read` value import, and `SdkInvoice` and `SdkInvoiceLine` to the `./read` type import.

- [ ] **Step 5: Implement the writes**, appended after `deleteDiscount` (`write.ts:678-693`):

```ts
/**
 * Who an invoice answer names: the customer row's display name, never the
 * invoice's snapshot columns, which api-created invoices leave empty.
 */
export type CustomerNameOf = (customerId: string) => Promise<string | null>;

/** Guards against a route answering something that is not an invoice. */
const invoiceFrom = (value: unknown): SdkInvoice => {
	if (
		!hasId(value) ||
		!("number" in value) ||
		typeof value.number !== "string"
	) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered an invoice write with something that is not an invoice.",
		);
	}
	// SAFETY: validated by the route against the version's invoice response
	// schema before it was returned; `id` and `number` are checked above.
	return value as unknown as SdkInvoice;
};

/** Guards against a route answering something that is not an invoice line. */
const invoiceLineFrom = (value: unknown): SdkInvoiceLine => {
	if (
		!hasId(value) ||
		!("invoice_id" in value) ||
		typeof value.invoice_id !== "string"
	) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered an invoice line write with something that is not a line.",
		);
	}
	// SAFETY: validated by the route against the version's invoice item
	// response schema; `id` and `invoice_id` are checked above.
	return value as unknown as SdkInvoiceLine;
};

/**
 * The invoice routes read `:id` unchecked, so a malformed id would reach a
 * uuid comparison and read as the instance failing; it gets the verdict a
 * missing invoice gets instead.
 */
const requireInvoiceId = (invoiceId: string): void => {
	if (!invoiceIdSchema.safeParse(invoiceId).success) {
		throw new StudioDomainError(
			"unknown_invoice",
			`"${invoiceId}" is not an invoice id.`,
		);
	}
};

const requireLineId = (lineId: string): void => {
	if (!invoiceLineIdSchema.safeParse(lineId).success) {
		throw new StudioDomainError(
			"unknown_invoice_line",
			`"${lineId}" is not an invoice line id.`,
		);
	}
};

/** Run one invoice callable and translate its refusal into the invoice codes. */
const invoiceCall = async (
	call: () => Promise<unknown>,
): Promise<SdkInvoice> => {
	try {
		return invoiceFrom(await call());
	} catch (error) {
		throw toInvoiceDomainError(error);
	}
};

/**
 * Create a draft. The name is read before the write: once the draft exists,
 * a failed read must not look like a failed create and invite a second one.
 */
export const createInvoice = async (
	api: DomainWriteCallables,
	input: unknown,
	nameOf: CustomerNameOf,
): Promise<InvoiceSummary> => {
	const parsed = invoiceCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	const customerName = await nameOf(parsed.data.customer_id);
	try {
		return toInvoiceSummary(
			invoiceFrom(await api.invoices.create({ body: parsed.data })),
			customerName,
		);
	} catch (error) {
		// Nothing addresses the invoice yet: a 404 is the customer or the
		// subscription the payload named.
		throw recodeNotFound(toInvoiceDomainError(error), "invalid_input");
	}
};

/**
 * Edit a draft's description, collection method or days until due. The name
 * is read after the write, when the answer says whose invoice it is.
 */
export const updateInvoice = async (
	api: DomainWriteCallables,
	invoiceId: string,
	patch: unknown,
	nameOf: CustomerNameOf,
): Promise<InvoiceSummary> => {
	requireInvoiceId(invoiceId);
	const parsed = invoiceUpdateInputSchema.safeParse(patch);
	if (!parsed.success) throw invalidInput(parsed.error);

	const invoice = await invoiceCall(() =>
		api.invoices.update({ params: { id: invoiceId }, body: parsed.data }),
	);
	return toInvoiceSummary(invoice, await nameOf(invoice.customer_id));
};

/**
 * One status action. The body is `{}`, never absent: finalize's route
 * validates an object (its `auto_advance`, which Studio leaves unset) and
 * the other two ignore it.
 */
const invoiceAction = async (
	callable: DomainWriteCallable,
	invoiceId: string,
	nameOf: CustomerNameOf,
): Promise<InvoiceSummary> => {
	requireInvoiceId(invoiceId);
	const invoice = await invoiceCall(() =>
		callable({ params: { id: invoiceId }, body: {} }),
	);
	return toInvoiceSummary(invoice, await nameOf(invoice.customer_id));
};

/** DRAFT → OPEN. An empty draft is `invoice_has_no_lines`. */
export const finalizeInvoice = (
	api: DomainWriteCallables,
	invoiceId: string,
	nameOf: CustomerNameOf,
): Promise<InvoiceSummary> =>
	invoiceAction(api.invoices.finalize, invoiceId, nameOf);

/** DRAFT or OPEN → VOID, final. */
export const voidInvoice = (
	api: DomainWriteCallables,
	invoiceId: string,
	nameOf: CustomerNameOf,
): Promise<InvoiceSummary> =>
	invoiceAction(api.invoices.void, invoiceId, nameOf);

/** OPEN → UNCOLLECTIBLE, final. */
export const markInvoiceUncollectible = (
	api: DomainWriteCallables,
	invoiceId: string,
	nameOf: CustomerNameOf,
): Promise<InvoiceSummary> =>
	invoiceAction(api.invoices.markUncollectible, invoiceId, nameOf);

/** Add a line to a draft. The path's invoice id wins over any in the body. */
export const createInvoiceLine = async (
	api: DomainWriteCallables,
	invoiceId: string,
	input: unknown,
): Promise<InvoiceLine> => {
	requireInvoiceId(invoiceId);
	const parsed = invoiceLineCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	try {
		return toInvoiceLine(
			invoiceLineFrom(
				await api.invoiceItems.create({
					body: { ...parsed.data, invoice_id: invoiceId },
				}),
			),
		);
	} catch (error) {
		// The item route reports a missing invoice with its item code.
		throw toInvoiceDomainError(error, {
			INVOICE_ITEM_NOT_FOUND: "unknown_invoice",
		});
	}
};

/**
 * The item routes address a line by its own id alone, so the lane checks
 * that the line sits on the path's invoice first. Without the check, a stale
 * url would change another invoice's line.
 */
const requireLineOnInvoice = async (
	api: DomainWriteCallables,
	invoiceId: string,
	lineId: string,
): Promise<void> => {
	let line: SdkInvoiceLine;
	try {
		line = invoiceLineFrom(
			await api.invoiceItems.retrieve({ params: { id: lineId } }),
		);
	} catch (error) {
		throw toInvoiceDomainError(error);
	}
	if (line.invoice_id.toLowerCase() !== invoiceId.toLowerCase()) {
		throw new StudioDomainError(
			"unknown_invoice_line",
			`invoice "${invoiceId}" has no line "${lineId}".`,
		);
	}
};

/** Change a draft's line; the SDK re-taxes it and re-totals the invoice. */
export const updateInvoiceLine = async (
	api: DomainWriteCallables,
	invoiceId: string,
	lineId: string,
	patch: unknown,
): Promise<InvoiceLine> => {
	requireInvoiceId(invoiceId);
	requireLineId(lineId);
	const parsed = invoiceLineUpdateInputSchema.safeParse(patch);
	if (!parsed.success) throw invalidInput(parsed.error);
	await requireLineOnInvoice(api, invoiceId, lineId);

	try {
		return toInvoiceLine(
			invoiceLineFrom(
				await api.invoiceItems.update({
					params: { id: lineId },
					body: parsed.data,
				}),
			),
		);
	} catch (error) {
		throw toInvoiceDomainError(error);
	}
};

/** Remove a draft's line; the SDK re-totals the invoice. */
export const deleteInvoiceLine = async (
	api: DomainWriteCallables,
	invoiceId: string,
	lineId: string,
): Promise<InvoiceLineDeleted> => {
	requireInvoiceId(invoiceId);
	requireLineId(lineId);
	await requireLineOnInvoice(api, invoiceId, lineId);

	try {
		return deletedFrom(
			await api.invoiceItems.delete({ params: { id: lineId } }),
			"invoice line",
		);
	} catch (error) {
		throw toInvoiceDomainError(error);
	}
};
```

- [ ] **Step 6: Complete the existing fake callable trees.** They fail `tsc -p tsconfig.tests.json` once `DomainWriteCallables` gains two members. Each file already has a local refuser, so add the two members after its `discounts` member, using that file's refuser.
  - `domain-writes-catalog.test.ts`: after each `discounts` member (`:192`, `:237`, `:261-265`), using `refuse`:

    ```ts
    		invoices: {
    			create: refuse,
    			update: refuse,
    			finalize: refuse,
    			void: refuse,
    			markUncollectible: refuse,
    		},
    		invoiceItems: {
    			create: refuse,
    			retrieve: refuse,
    			update: refuse,
    			delete: refuse,
    		},
    ```

  - `domain-routes-catalog.test.ts`: after `:441` and after `:721-725`, the same block with `unexpected` in place of `refuse`.
  - `domain-phase3-contract.test.ts`: after `:337`, the same block with `refuse`.
  - `domain-lane.test.ts`: after the `discounts` block ending at `:936`. This file writes its refusers inline, so add:

    ```ts
    			invoices: {
    				create: async () => {
    					throw new Error("no invoice write under test here");
    				},
    				update: async () => {
    					throw new Error("no invoice write under test here");
    				},
    				finalize: async () => {
    					throw new Error("no invoice write under test here");
    				},
    				void: async () => {
    					throw new Error("no invoice write under test here");
    				},
    				markUncollectible: async () => {
    					throw new Error("no invoice write under test here");
    				},
    			},
    			invoiceItems: {
    				create: async () => {
    					throw new Error("no invoice line write under test here");
    				},
    				retrieve: async () => {
    					throw new Error("no invoice line write under test here");
    				},
    				update: async () => {
    					throw new Error("no invoice line write under test here");
    				},
    				delete: async () => {
    					throw new Error("no invoice line write under test here");
    				},
    			},
    ```

- [ ] **Step 7: Run the test and confirm it passes**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-writes-invoices.test.ts tests/domain-writes-catalog.test.ts tests/domain-phase3-contract.test.ts`
Expected: PASS. That is 10 pure and 8 Docker cases in the new file, 0 skipped, and the two existing suites still green.

- [ ] **Step 8: Type-check**

Run: `bunx tsc -p packages/studio/tsconfig.json --noEmit && bunx tsc -p packages/studio/tsconfig.tests.json --noEmit`
Expected: both exit 0. `index.ts` still compiles: it only passes the callable tree through, and `launch.ts:128` types `$api` as `DomainWriteCallables`, so the two new members arrive from the instance's real `$api` (`packages/senly/src/api/index.ts:609-625`).

- [ ] **Step 9: Format and commit**

```bash
bunx oxfmt packages/studio/src/lanes/domain/write.ts packages/studio/tests/domain-writes-invoices.test.ts packages/studio/tests/domain-lane.test.ts packages/studio/tests/domain-phase3-contract.test.ts packages/studio/tests/domain-routes-catalog.test.ts packages/studio/tests/domain-writes-catalog.test.ts
git add packages/studio/src/lanes/domain/write.ts packages/studio/tests/domain-writes-invoices.test.ts packages/studio/tests/domain-lane.test.ts packages/studio/tests/domain-phase3-contract.test.ts packages/studio/tests/domain-routes-catalog.test.ts packages/studio/tests/domain-writes-catalog.test.ts
git commit -m "feat(studio): write invoices and their lines through the sdk" -m "Drafts, lines and the three status actions run through \$api.invoices and \$api.invoiceItems, so each is validated, evented and audited as an API call is. The item routes address a line by its own id, so the lane first checks the line belongs to the invoice in the path."
```

---

### Task C5: Invoice routes

**Files:**

- Modify: `packages/studio/src/lanes/domain/index.ts`. The anchors, top to bottom:
  - `:13-35` contract values and `:36-77` contract types
  - `:83-106` reads and `:108-124` writes
  - `:167-283` the `DomainLane` type
  - after `:405` (`callables`) and `:554-561` (lane methods)
  - after `:627` (paths)
  - `:672-691` (`byId`)
  - after `:1024` (route table) and after `:1044` (`idFrom`)
- Test: `packages/studio/tests/domain-routes-invoices.test.ts` (create; pure, plus a booted connector with no database)

**Interfaces:**

- Consumes: C1's `invoiceListQuerySchema`, `decodeInvoiceListQuery` and the types; C3's `readInvoices`, `readInvoiceDetail`, `readCustomerName`; C4's ten write functions.
- Produces: the ten `DomainLane` methods and the ten routes in the section header's table.

- [ ] **Step 1: Write the failing test** `packages/studio/tests/domain-routes-invoices.test.ts`:

```ts
import { mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

/**
 * The invoice routes: which op and lane method each path and verb resolve
 * to, the 404/405 split, the query the list forwards, the status each
 * invoice refusal answers with, and the read-only connector refusing every
 * invoice write before it reaches the lane while the journal still names
 * the op. No database: `matchDomainRoute` is pure, the refusals come from
 * fake callables, and the connector gate runs before any lane method.
 */
import {
	createDomainLane,
	domainRoutes,
	matchDomainRoute,
} from "../src/lanes/domain";
import type {
	DomainContext,
	DomainLane,
	DomainWriteCallable,
	DomainWriteCallables,
} from "../src/lanes/domain";
import { DOMAIN_LANE_BASE } from "../src/lanes/domain/contract";
import { buildHandshake, startStudioConnector } from "../src/server/connector";
import { createRpcJournal, journalPath } from "../src/server/journal";
import type { RpcJournalEntry } from "../src/server/journal";
import { generatePairingToken } from "../src/server/security";
import { bootOnFreePort } from "./support/free-port";

const INVOICE_ID = "in_00000000-0000-4000-8000-000000007300";
const CUSTOMER_ID = "cus_00000000-0000-4000-8000-000000007301";
const LINE_ID = "il_7";

type Recorded = { method: string; args: unknown[] };

/** A lane whose every method records its call and answers a marker. */
const recordingLane = (): { lane: DomainLane; calls: Recorded[] } => {
	const calls: Recorded[] = [];
	const record =
		(method: string) =>
		(...args: unknown[]): Promise<never> => {
			calls.push({ method, args });
			// SAFETY: the routes only forward what the lane answers, so a marker
			// stands in for every return type.
			return Promise.resolve({ recorded: method } as never);
		};
	// SAFETY: only the invoice routes run here, and each reaches only the
	// invoice methods this lane defines.
	const lane = {
		listInvoices: record("listInvoices"),
		getInvoice: record("getInvoice"),
		createInvoice: record("createInvoice"),
		updateInvoice: record("updateInvoice"),
		finalizeInvoice: record("finalizeInvoice"),
		voidInvoice: record("voidInvoice"),
		markInvoiceUncollectible: record("markInvoiceUncollectible"),
		createInvoiceLine: record("createInvoiceLine"),
		updateInvoiceLine: record("updateInvoiceLine"),
		deleteInvoiceLine: record("deleteInvoiceLine"),
	} as unknown as DomainLane;
	return { lane, calls };
};

const domainUrl = (path: string): URL =>
	new URL(`http://127.0.0.1${DOMAIN_LANE_BASE}${path}`);

describe("studio domain invoice routes", () => {
	it("resolves every invoice path and verb to its op and lane method", async () => {
		const body = { description: "Retainer" };
		const detail = `/invoices/${INVOICE_ID}`;
		const line = `${detail}/lines/${LINE_ID}`;
		const cases: Array<{
			path: string;
			method: string;
			op: string;
			status: number;
			call: Recorded;
		}> = [
			{
				path: "/invoices",
				method: "GET",
				op: "invoices.list",
				status: 200,
				call: { method: "listInvoices", args: [{ limit: 25 }] },
			},
			{
				path: detail,
				method: "GET",
				op: "invoices.get",
				status: 200,
				call: { method: "getInvoice", args: [INVOICE_ID] },
			},
			{
				path: "/invoices",
				method: "POST",
				op: "invoices.create",
				status: 201,
				call: { method: "createInvoice", args: [body] },
			},
			{
				path: detail,
				method: "PUT",
				op: "invoices.update",
				status: 200,
				call: { method: "updateInvoice", args: [INVOICE_ID, body] },
			},
			{
				path: `${detail}/finalize`,
				method: "POST",
				op: "invoices.finalize",
				status: 200,
				call: { method: "finalizeInvoice", args: [INVOICE_ID] },
			},
			{
				path: `${detail}/void`,
				method: "POST",
				op: "invoices.void",
				status: 200,
				call: { method: "voidInvoice", args: [INVOICE_ID] },
			},
			{
				path: `${detail}/mark_uncollectible`,
				method: "POST",
				op: "invoices.mark_uncollectible",
				status: 200,
				call: { method: "markInvoiceUncollectible", args: [INVOICE_ID] },
			},
			{
				path: `${detail}/lines`,
				method: "POST",
				op: "invoice_lines.create",
				status: 201,
				call: { method: "createInvoiceLine", args: [INVOICE_ID, body] },
			},
			{
				path: line,
				method: "PUT",
				op: "invoice_lines.update",
				status: 200,
				call: {
					method: "updateInvoiceLine",
					args: [INVOICE_ID, LINE_ID, body],
				},
			},
			{
				path: line,
				method: "DELETE",
				op: "invoice_lines.delete",
				status: 200,
				call: { method: "deleteInvoiceLine", args: [INVOICE_ID, LINE_ID] },
			},
		];

		for (const { path, method, op, status, call } of cases) {
			const { lane, calls } = recordingLane();
			const url = domainUrl(path);
			const match = matchDomainRoute(domainRoutes(lane), url, method);
			if (!match.ok) throw new Error(`expected ${method} ${path} to match`);
			expect(match.route.op, `${method} ${path}`).toBe(op);

			const result = await match.route.handle(url, body);

			expect(result, `${method} ${path}`).toEqual({
				status,
				body: { recorded: call.method },
			});
			expect(calls, `${method} ${path}`).toEqual([call]);
		}
	});

	it("answers a verb a path lacks with its allow list", () => {
		const routes = domainRoutes(recordingLane().lane);
		const allowed = (path: string, method: string) => {
			const match = matchDomainRoute(routes, domainUrl(path), method);
			if (match.ok || match.reason !== "method_not_allowed") {
				throw new Error(`expected ${method} ${path} to be a 405`);
			}
			return [...match.allow].sort();
		};

		expect(allowed(`/invoices/${INVOICE_ID}`, "PATCH")).toEqual(["GET", "PUT"]);
		expect(allowed(`/invoices/${INVOICE_ID}/finalize`, "GET")).toEqual([
			"POST",
		]);
		expect(allowed(`/invoices/${INVOICE_ID}/lines`, "GET")).toEqual(["POST"]);
		expect(allowed(`/invoices/${INVOICE_ID}/lines/${LINE_ID}`, "POST")).toEqual(
			["DELETE", "PUT"],
		);
	});

	it("has no pay route, and no deeper line path", () => {
		const routes = domainRoutes(recordingLane().lane);
		for (const path of [
			`/invoices/${INVOICE_ID}/pay`,
			`/invoices/${INVOICE_ID}/lines/${LINE_ID}/extra`,
		]) {
			expect(matchDomainRoute(routes, domainUrl(path), "POST"), path).toEqual({
				ok: false,
				reason: "unknown_route",
			});
		}
	});

	it("passes the list's own query through, and refuses a bad one first", async () => {
		const { lane, calls } = recordingLane();
		const routes = domainRoutes(lane);
		const list = (query: string) => {
			const url = domainUrl(`/invoices?${query}`);
			const match = matchDomainRoute(routes, url, "GET");
			if (!match.ok) throw new Error("expected the invoice list to match");
			return match.route.handle(url);
		};

		expect(
			await list(`status=OPEN&customer=${CUSTOMER_ID}&number=%20inv-1001%20`),
		).toMatchObject({ status: 200 });
		expect(calls).toEqual([
			{
				method: "listInvoices",
				args: [
					{
						limit: 25,
						status: "OPEN",
						customer: CUSTOMER_ID,
						number: "INV-1001",
					},
				],
			},
		]);

		const refused = await list("status=PENDING");
		expect(refused.status).toBe(400);
		expect(refused.body).toMatchObject({ code: "invalid_query" });
		// The decode failed first: the lane was never asked to read.
		expect(calls).toHaveLength(1);
	});
});

describe("studio domain invoice refusals over the routes", () => {
	/** An `ApiError` as the SDK throws it, wrapped one link deep. */
	const apiError = (
		statusCode: number,
		errorCode: string,
		message: string,
	): Error =>
		Object.assign(new Error(message), {
			name: "ENDPOINT_ERROR",
			cause: Object.assign(new Error(message), { statusCode, errorCode }),
		});

	/**
	 * A real lane over callables that all refuse with `refusal`, except the
	 * line lookup, which finds the line on {@link INVOICE_ID}. `writes` records
	 * which write callables were reached.
	 */
	const refusingLane = (refusal: Error) => {
		const writes: string[] = [];
		const reject =
			(op: string): DomainWriteCallable =>
			async () => {
				writes.push(op);
				throw refusal;
			};
		const unexpected: DomainWriteCallable = async () => {
			throw new Error("no such write under test here");
		};
		const api: DomainWriteCallables = {
			customers: { create: unexpected, update: unexpected, delete: unexpected },
			webhookDeliveries: { replay: unexpected },
			products: { create: unexpected, update: unexpected, delete: unexpected },
			prices: {
				create: unexpected,
				update: unexpected,
				archive: unexpected,
				tiers: { create: unexpected },
			},
			discounts: { create: unexpected, update: unexpected, delete: unexpected },
			invoices: {
				create: reject("invoices.create"),
				update: reject("invoices.update"),
				finalize: reject("invoices.finalize"),
				void: reject("invoices.void"),
				markUncollectible: reject("invoices.markUncollectible"),
			},
			invoiceItems: {
				create: reject("invoiceItems.create"),
				retrieve: async () => ({ id: LINE_ID, invoice_id: INVOICE_ID }),
				update: reject("invoiceItems.update"),
				delete: reject("invoiceItems.delete"),
			},
		};
		// SAFETY: every case here fails inside a write, before any read.
		const lane = createDomainLane({
			ctxPromise: Promise.resolve({} as DomainContext),
			api,
		});
		const request = async (method: string, path: string, body?: unknown) => {
			const url = domainUrl(path);
			const match = matchDomainRoute(domainRoutes(lane), url, method);
			if (!match.ok) throw new Error(`expected ${method} ${path} to match`);
			return match.route.handle(url, body);
		};
		return { request, writes };
	};

	it("answers each invoice refusal with its code, its status and the api's sentence", async () => {
		const cases: Array<{
			refusal: [number, string];
			method: string;
			path: string;
			body?: unknown;
			answer: [number, string];
		}> = [
			{
				refusal: [400, "INVOICE_NO_LINE_ITEMS"],
				method: "POST",
				path: `/invoices/${INVOICE_ID}/finalize`,
				answer: [400, "invoice_has_no_lines"],
			},
			{
				refusal: [400, "INVOICE_NOT_DRAFT"],
				method: "PUT",
				path: `/invoices/${INVOICE_ID}`,
				body: { description: "Late" },
				answer: [409, "invoice_not_draft"],
			},
			{
				refusal: [409, "INVOICE_NOT_DRAFT"],
				method: "PUT",
				path: `/invoices/${INVOICE_ID}/lines/${LINE_ID}`,
				body: { quantity: 2 },
				answer: [409, "invoice_not_draft"],
			},
			{
				refusal: [400, "INVOICE_ALREADY_VOIDED"],
				method: "POST",
				path: `/invoices/${INVOICE_ID}/void`,
				answer: [409, "invoice_status_changed"],
			},
			{
				refusal: [409, "INVALID_STATUS_TRANSITION"],
				method: "POST",
				path: `/invoices/${INVOICE_ID}/mark_uncollectible`,
				answer: [409, "invoice_status_changed"],
			},
			{
				refusal: [404, "INVOICE_NOT_FOUND"],
				method: "POST",
				path: `/invoices/${INVOICE_ID}/finalize`,
				answer: [404, "unknown_invoice"],
			},
		];

		for (const { refusal, method, path, body, answer } of cases) {
			const sentence = `the api's sentence for ${refusal[1]}`;
			const { request } = refusingLane(
				apiError(refusal[0], refusal[1], sentence),
			);
			expect(await request(method, path, body), `${method} ${path}`).toEqual({
				status: answer[0],
				body: { code: answer[1], message: sentence },
			});
		}
	});

	it("refuses malformed ids with 404 before any write", async () => {
		const { request, writes } = refusingLane(new Error("unreachable"));

		expect(await request("POST", "/invoices/in_nope/finalize")).toMatchObject({
			status: 404,
			body: { code: "unknown_invoice" },
		});
		expect(
			await request("DELETE", `/invoices/${INVOICE_ID}/lines/il_x`),
		).toMatchObject({ status: 404, body: { code: "unknown_invoice_line" } });
		expect(writes).toEqual([]);
	});
});

describe("studio domain invoice writes on a read-only connector", () => {
	const sandboxes: string[] = [];
	const makeRoot = async (): Promise<string> => {
		const root = join(
			tmpdir(),
			`senly-studio-invoices-${process.pid}-${Math.random().toString(36).slice(2)}`,
		);
		await mkdir(root, { recursive: true });
		sandboxes.push(root);
		return root;
	};

	afterAll(async () => {
		await Promise.all(
			sandboxes.map((root) => rm(root, { recursive: true, force: true })),
		);
	});

	const readEntries = async (root: string): Promise<RpcJournalEntry[]> =>
		(await readFile(journalPath(root), "utf8").catch(() => ""))
			.split("\n")
			.filter((line) => line !== "")
			// SAFETY: the journal writes one entry per line.
			.map((line) => JSON.parse(line) as RpcJournalEntry);

	// The journal lands from the response's `finish` listener a tick after
	// `fetch` resolves, so poll the observable condition and let a failure
	// name it, rather than sleep a guessed duration.
	const entries = async (
		root: string,
		expected: number,
	): Promise<RpcJournalEntry[]> => {
		for (let attempt = 0; attempt < 80; attempt++) {
			const found = await readEntries(root);
			if (found.length >= expected) return found;
			const { promise, resolve } = Promise.withResolvers<void>();
			setTimeout(resolve, 25);
			await promise;
		}
		throw new Error(`the journal never reached ${expected} entries`);
	};

	it("refuses every invoice write before the lane, and journals each op", async () => {
		const { lane, calls } = recordingLane();
		const token = generatePairingToken();
		const root = await makeRoot();
		const server = await bootOnFreePort((port) =>
			startStudioConnector({
				port,
				token,
				handshake: buildHandshake({
					connectorVersion: "0.0.0",
					apiVersion: "2026-08-27",
					appName: "studio-invoices-read-only-test",
					nodeEnv: "development",
					readOnly: true,
				}),
				domain: domainRoutes(lane),
				journal: createRpcJournal({ root }),
			}),
		);

		const writes: Array<[string, string, string]> = [
			["POST", "/invoices", "invoices.create"],
			["PUT", `/invoices/${INVOICE_ID}`, "invoices.update"],
			["POST", `/invoices/${INVOICE_ID}/finalize`, "invoices.finalize"],
			["POST", `/invoices/${INVOICE_ID}/void`, "invoices.void"],
			[
				"POST",
				`/invoices/${INVOICE_ID}/mark_uncollectible`,
				"invoices.mark_uncollectible",
			],
			["POST", `/invoices/${INVOICE_ID}/lines`, "invoice_lines.create"],
			[
				"PUT",
				`/invoices/${INVOICE_ID}/lines/${LINE_ID}`,
				"invoice_lines.update",
			],
			[
				"DELETE",
				`/invoices/${INVOICE_ID}/lines/${LINE_ID}`,
				"invoice_lines.delete",
			],
		];

		try {
			for (const [method, path] of writes) {
				const response = await fetch(
					`${server.url}${DOMAIN_LANE_BASE}${path}`,
					{
						method,
						headers: {
							"x-studio-token": token,
							"content-type": "application/json",
						},
						body: method === "DELETE" ? undefined : "{}",
					},
				);
				expect(response.status, `${method} ${path}`).toBe(403);
				expect(await response.json()).toMatchObject({ code: "read_only" });
			}

			const journaled = await entries(root, writes.length);
			expect(journaled.map((entry) => [entry.op, entry.status])).toEqual(
				writes.map(([, , op]) => [op, 403]),
			);
			expect(calls).toEqual([]);
		} finally {
			await server.stop();
		}
	});
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-routes-invoices.test.ts`
Expected: FAIL. The first case throws `expected GET /invoices to match`.

- [ ] **Step 3: Extend the imports.** Add these to the `./contract` value import (`index.ts:13-35`): `decodeInvoiceListQuery`, `invoiceListQuerySchema`. Add these to the `./contract` type import (`:36-77`): `InvoiceDetail`, `InvoiceLine`, `InvoiceLineDeleted`, `InvoiceList`, `InvoiceListQueryInput`, `InvoiceSummary`. Add these to the `./read` import (`:83-106`): `readCustomerName`, `readInvoiceDetail`, `readInvoices`. Add these to the `./write` import (`:108-124`): `createInvoice`, `createInvoiceLine`, `deleteInvoiceLine`, `finalizeInvoice`, `markInvoiceUncollectible`, `updateInvoice`, `updateInvoiceLine`, `voidInvoice`.

- [ ] **Step 4: Extend `DomainLane`.** Insert before the closing `};` of the type (`index.ts:283`):

```ts
	/** Validates and defaults its own query, like {@link listCustomers}. */
	listInvoices(query: InvoiceListQueryInput): Promise<InvoiceList>;
	/** Rejects with `unknown_invoice` when the id resolves to nothing. */
	getInvoice(invoiceId: string): Promise<InvoiceDetail>;
	/** Creates a draft through `POST /invoices`. */
	createInvoice(input: unknown): Promise<InvoiceSummary>;
	/** Edits a draft; `invoice_not_draft` once it has left DRAFT. */
	updateInvoice(invoiceId: string, input: unknown): Promise<InvoiceSummary>;
	/** `invoice_has_no_lines` for an empty draft. */
	finalizeInvoice(invoiceId: string): Promise<InvoiceSummary>;
	/** Final. `invoice_status_changed` unless DRAFT or OPEN. */
	voidInvoice(invoiceId: string): Promise<InvoiceSummary>;
	/** Final. `invoice_status_changed` unless OPEN. */
	markInvoiceUncollectible(invoiceId: string): Promise<InvoiceSummary>;
	/** Adds a line to a draft; the SDK re-totals it. */
	createInvoiceLine(invoiceId: string, input: unknown): Promise<InvoiceLine>;
	/** `unknown_invoice_line` when the line is not on this invoice. */
	updateInvoiceLine(
		invoiceId: string,
		lineId: string,
		input: unknown,
	): Promise<InvoiceLine>;
	deleteInvoiceLine(
		invoiceId: string,
		lineId: string,
	): Promise<InvoiceLineDeleted>;
```

- [ ] **Step 5: Implement the lane methods.** Insert after `callables` (`index.ts:397-405`):

```ts
const customerNameOf = (customerId: string): Promise<string | null> =>
	run((ctx) => readCustomerName(ctx, customerId));
```

Then insert after `deleteDiscount` (`index.ts:560-561`), before the object's closing `};`:

```ts
		listInvoices: (query) => {
			const parsed = invoiceListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(parsed.error, "the invoice query could not be parsed."),
				);
			}
			return run((ctx) => readInvoices(ctx, parsed.data));
		},
		getInvoice: (invoiceId) =>
			run((ctx) => readInvoiceDetail(ctx, invoiceId)),
		createInvoice: async (payload) =>
			createInvoice(callables(), payload, customerNameOf),
		updateInvoice: async (invoiceId, payload) =>
			updateInvoice(callables(), invoiceId, payload, customerNameOf),
		finalizeInvoice: async (invoiceId) =>
			finalizeInvoice(callables(), invoiceId, customerNameOf),
		voidInvoice: async (invoiceId) =>
			voidInvoice(callables(), invoiceId, customerNameOf),
		markInvoiceUncollectible: async (invoiceId) =>
			markInvoiceUncollectible(callables(), invoiceId, customerNameOf),
		createInvoiceLine: async (invoiceId, payload) =>
			createInvoiceLine(callables(), invoiceId, payload),
		updateInvoiceLine: async (invoiceId, lineId, payload) =>
			updateInvoiceLine(callables(), invoiceId, lineId, payload),
		deleteInvoiceLine: async (invoiceId, lineId) =>
			deleteInvoiceLine(callables(), invoiceId, lineId),
```

- [ ] **Step 6: Add the paths** after `DISCOUNT_DETAIL_PATH` (`index.ts:627`):

```ts
const INVOICES_PATH = `${DOMAIN_LANE_BASE}/invoices`;
const INVOICE_DETAIL_PATH = `${INVOICES_PATH}/${ID_SEGMENT}`;
const INVOICE_FINALIZE_PATH = `${INVOICE_DETAIL_PATH}/finalize`;
const INVOICE_VOID_PATH = `${INVOICE_DETAIL_PATH}/void`;
const INVOICE_MARK_UNCOLLECTIBLE_PATH = `${INVOICE_DETAIL_PATH}/mark_uncollectible`;
const INVOICE_LINES_PATH = `${INVOICE_DETAIL_PATH}/lines`;
// Two `:id` placeholders: `pathMatches` treats each one as its own segment.
const INVOICE_LINE_DETAIL_PATH = `${INVOICE_LINES_PATH}/${ID_SEGMENT}`;
```

- [ ] **Step 7: Let `byId` answer a status.** A line create answers 201 on an action path. Replace `index.ts:672-691` with:

```ts
const byId = (
	base: string,
	url: URL,
	noun: string,
	read: (id: string) => Promise<unknown>,
	action?: string,
	status = 200,
): Promise<DomainRouteResult> => {
	const id = idFrom(base, url.pathname, action);
	if (id === null) {
		return Promise.resolve(
			failure(
				new StudioDomainError(
					"invalid_query",
					`a ${noun} id is required in the path.`,
				),
			),
		);
	}
	return answer(() => read(id), status);
};

/**
 * A line route: pull `<id>` and `<lineId>` from
 * `${INVOICES_PATH}/<id>/lines/<lineId>`, or answer `invalid_query`.
 */
const byLine = (
	url: URL,
	read: (invoiceId: string, lineId: string) => Promise<unknown>,
): Promise<DomainRouteResult> => {
	const ids = lineIdsFrom(url.pathname);
	if (ids === null) {
		return Promise.resolve(
			failure(
				new StudioDomainError(
					"invalid_query",
					"an invoice id and a line id are required in the path.",
				),
			),
		);
	}
	return answer(() => read(ids.invoiceId, ids.lineId));
};
```

- [ ] **Step 8: Add the routes.** Insert after the `discounts.delete` entry (`index.ts:1018-1024`), before the table's closing `];`:

```ts
	{
		method: "GET",
		op: "invoices.list",
		path: INVOICES_PATH,
		handle: (url) =>
			listing(
				decodeInvoiceListQuery,
				url,
				"the invoice query could not be parsed.",
				(query) => lane.listInvoices(query),
			),
	},
	{
		method: "GET",
		op: "invoices.get",
		path: INVOICE_DETAIL_PATH,
		handle: (url) =>
			byId(INVOICES_PATH, url, "invoice", (id) => lane.getInvoice(id)),
	},
	{
		method: "POST",
		op: "invoices.create",
		path: INVOICES_PATH,
		// 201, for `customers.create`'s reason: it is what `POST /invoices`
		// answers.
		handle: (_url, body) => answer(() => lane.createInvoice(body), 201),
	},
	{
		method: "PUT",
		op: "invoices.update",
		path: INVOICE_DETAIL_PATH,
		// PUT like every sibling update; the SDK's own route is POST.
		handle: (url, body) =>
			byId(INVOICES_PATH, url, "invoice", (id) =>
				lane.updateInvoice(id, body),
			),
	},
	{
		method: "POST",
		op: "invoices.finalize",
		path: INVOICE_FINALIZE_PATH,
		handle: (url) =>
			byId(
				INVOICES_PATH,
				url,
				"invoice",
				(id) => lane.finalizeInvoice(id),
				"finalize",
			),
	},
	{
		method: "POST",
		op: "invoices.void",
		path: INVOICE_VOID_PATH,
		handle: (url) =>
			byId(INVOICES_PATH, url, "invoice", (id) => lane.voidInvoice(id), "void"),
	},
	{
		method: "POST",
		op: "invoices.mark_uncollectible",
		path: INVOICE_MARK_UNCOLLECTIBLE_PATH,
		handle: (url) =>
			byId(
				INVOICES_PATH,
				url,
				"invoice",
				(id) => lane.markInvoiceUncollectible(id),
				"mark_uncollectible",
			),
	},
	{
		method: "POST",
		op: "invoice_lines.create",
		path: INVOICE_LINES_PATH,
		handle: (url, body) =>
			byId(
				INVOICES_PATH,
				url,
				"invoice",
				(id) => lane.createInvoiceLine(id, body),
				"lines",
				201,
			),
	},
	{
		method: "PUT",
		op: "invoice_lines.update",
		path: INVOICE_LINE_DETAIL_PATH,
		handle: (url, body) =>
			byLine(url, (invoiceId, lineId) =>
				lane.updateInvoiceLine(invoiceId, lineId, body),
			),
	},
	{
		method: "DELETE",
		op: "invoice_lines.delete",
		path: INVOICE_LINE_DETAIL_PATH,
		handle: (url) =>
			byLine(url, (invoiceId, lineId) =>
				lane.deleteInvoiceLine(invoiceId, lineId),
			),
	},
```

- [ ] **Step 9: Add the two-id path reader** after `idFrom` (`index.ts:1031-1044`):

```ts
/**
 * The `<id>` and `<lineId>` of `${INVOICES_PATH}/<id>/lines/<lineId>`, or
 * null if the path is not exactly that shape.
 */
const lineIdsFrom = (
	pathname: string,
): { invoiceId: string; lineId: string } | null => {
	const prefix = `${INVOICES_PATH}/`;
	if (!pathname.startsWith(prefix)) return null;
	const [invoiceId, lines, lineId, ...rest] = pathname
		.slice(prefix.length)
		.split("/");
	if (
		invoiceId === undefined ||
		invoiceId === "" ||
		lines !== "lines" ||
		lineId === undefined ||
		lineId === "" ||
		rest.length > 0
	) {
		return null;
	}
	return {
		invoiceId: decodeURIComponent(invoiceId),
		lineId: decodeURIComponent(lineId),
	};
};
```

- [ ] **Step 10: Run the test and confirm it passes, alongside the sibling route suites**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-routes-invoices.test.ts tests/domain-routes-catalog.test.ts tests/domain-routes-phase3.test.ts tests/rpc-journal.test.ts`
Expected: PASS. The new file has 7 tests. The catalog routes still answer through the reshaped `byId`, with its default status of 200 unchanged.

- [ ] **Step 11: Type-check all three configs and lint**

Run: `bunx tsc -p packages/studio/tsconfig.json --noEmit && bunx tsc -p packages/studio/tsconfig.tests.json --noEmit && bunx tsc -p packages/studio/ui/tsconfig.json --noEmit && bunx oxlint packages/studio`
Expected: every tsc run exits 0. oxlint exits 0 with no new warnings beyond the standing baseline.

- [ ] **Step 12: Format and commit**

```bash
bunx oxfmt packages/studio/src/lanes/domain/index.ts packages/studio/tests/domain-routes-invoices.test.ts
git add packages/studio/src/lanes/domain/index.ts packages/studio/tests/domain-routes-invoices.test.ts
git commit -m "feat(studio): route invoice reads, drafts and status actions" -m "Ten routes under /api/studio/domain/invoices, each journaled under its own op and refused on a read-only connector like every other write. Line paths carry both ids, because the SDK's item routes know only the line."
```

---

### Task C6: Gate — full lane suites, live smoke against the fixture, as-built

**Files:**

- Modify: `docs/superpowers/specs/2026-09-26-studio-invoices-phase5-design.md` (append `## As built (server lane)`)
- Modify: `docs/superpowers/specs/2026-09-08-senly-studio-design.md:1301` (roadmap row 5 note)

**Interfaces:**

- Consumes: everything above, PR A merged (recalculation, `PRICE_NOT_FOUND`, `days_until_due`) and PR B merged (fixture lines).
- Produces: a green PR C branch and the as-built record PR D reads.

- [ ] **Step 1: Run every domain suite with the containers up.** A skipped Docker suite does not count as passing.

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-invoices-contract.test.ts tests/domain-invoices-mapping.test.ts tests/domain-reads-invoices.test.ts tests/domain-writes-invoices.test.ts tests/domain-routes-invoices.test.ts tests/domain-lane.test.ts tests/domain-reads-catalog.test.ts tests/domain-writes-catalog.test.ts tests/domain-routes-catalog.test.ts tests/domain-catalog-contract.test.ts tests/domain-reads-phase3.test.ts tests/domain-routes-phase3.test.ts tests/domain-phase3-contract.test.ts tests/connector.test.ts tests/rpc-journal.test.ts`
Expected: every file passes with 0 skipped.

- [ ] **Step 2: Seed the fixture with PR B's lines**

Run: `cd apps/studio-fixture && bun run up && bun run seed`
Expected: the summary lists `invoices 20`, plus an `invoice_line_items` row count greater than 0.

- [ ] **Step 3: Start the connector** from the worktree root, as a named long-lived service on port 4990. Do not use 4983, which belongs to the user. Wait until the log shows `Senly Studio running at`:

`bunx senly-studio ./apps/studio-fixture/src/senly.ts --no-open --port 4990`

Copy `TOKEN` from the printed pairing URL's `#token=…` fragment.

- [ ] **Step 4: Drive the lane with curl and record each answer verbatim**

```bash
B=http://127.0.0.1:4990/api/studio/domain
H="x-studio-token: $TOKEN"
curl -s -H "$H" "$B/invoices?status=DRAFT" | jq '{n: (.data|length), first: .data[0]}'
ID=$(curl -s -H "$H" "$B/invoices?status=DRAFT" | jq -r '.data[0].id')
NUM=$(curl -s -H "$H" "$B/invoices/$ID" | jq -r '.invoice.number')
curl -s -H "$H" "$B/invoices/$ID" | jq '{invoice: .invoice | {status, customerName, subtotal, tax, total, amountDue, daysUntilDue}, lines: [.lines[] | {id, amount, taxAmount}], paymentIntents: (.paymentIntents|length), timeline: [.timeline[].type]}'
curl -s -H "$H" "$B/invoices?number=$(echo "$NUM" | tr 'A-Z' 'a-z')" | jq '[.data[].id]'
curl -s -o /dev/stderr -w '%{http_code}\n' -H "$H" -X POST "$B/invoices/$ID/finalize"
curl -s -w '\n%{http_code}\n' -H "$H" -X POST "$B/invoices/$ID/finalize"
curl -s -w '\n%{http_code}\n' -H "$H" -H 'content-type: application/json' -X POST "$B/invoices/$ID/lines" -d '{"description":"Late","unit_amount":100}'
curl -s -w '\n%{http_code}\n' -H "$H" -X POST "$B/invoices/$ID/pay"
```

Expected:

- The list answers 2 drafts.
- The draft's lines sum to its `subtotal`, and its `tax` equals the sum of the lines' `taxAmount`.
- The lower-cased number finds the same id.
- The first finalize answers 200 with `"status":"OPEN"`.
- The second finalize answers 409 `invoice_status_changed`.
- The line add answers 409 `invoice_not_draft`.
- `/pay` answers 404 `unknown_route`.
- Then run `tail -n 4` on the journal. The connector writes it under the app module's directory (`.senly/studio/rpc-audit.jsonl`, per `tests/launch.test.ts:258-260`), so here it is `apps/studio-fixture/src/.senly/studio/rpc-audit.jsonl`. It should show `invoices.finalize`, `invoices.finalize` and `invoice_lines.create`, then `unknown` for the pay path (`server/connector.ts:266`). Record anything that differs as a failure, not a pass.

- [ ] **Step 5: Check read-only mode.** Stop the service and restart it with `--read-only` added. Repeat only `curl -s -w '\n%{http_code}\n' -H "$H" -X POST "$B/invoices/<the other DRAFT id>/finalize"`.
      Expected: 403 `{"code":"read_only",…}`. `curl -s -H "$H" "$B/invoices/<that id>"` must still show `"status":"DRAFT"`, which proves the server side did not change. Stop the service.

- [ ] **Step 6: Restore the fixture**

Run: `cd apps/studio-fixture && bun run seed`
Expected: the same seeded-rows summary as Step 2. Both drafts are back in DRAFT.

- [ ] **Step 7: Record the as-built state.** Append to `docs/superpowers/specs/2026-09-26-studio-invoices-phase5-design.md`:

```markdown
#### As-built block for the spec (server lane): the executor rewrites it to match what actually shipped

- Routes under `/api/studio/domain`: `GET|POST /invoices`, `GET|PUT /invoices/:id`,
  `POST /invoices/:id/finalize|void|mark_uncollectible`, `POST /invoices/:id/lines`,
  `PUT|DELETE /invoices/:id/lines/:lineId`. Creates answer 201. No pay route.
- Ops `invoices.list|get|create|update|finalize|void|mark_uncollectible` and
  `invoice_lines.create|update|delete`, journaled like every domain rpc and refused
  with `read_only` on a read-only connector.
- Codes: `unknown_invoice` and `unknown_invoice_line` (404), `invoice_not_draft` and
  `invoice_status_changed` (409), `invoice_has_no_lines` (400). The SDK's
  `INVALID_STATUS_TRANSITION` and every `INVOICE_ALREADY_*` / `INVOICE_NOT_FINALIZED`
  verdict map to `invoice_status_changed`; `PRICE_NOT_FOUND` maps to `invalid_input`.
- `daysUntilDue` is read back as `round((due_date − created_at) / 1 day)` for a
  DRAFT SEND_INVOICE invoice and is null otherwise: the SDK stores only the due date.
- `customerName` uses the customers list's rule (name, email local part, phone).
  `InvoiceSummary` carries `currency`. The number search upper-cases its input.
- Line update and delete check the line belongs to the path's invoice through
  `invoiceItems.retrieve`, since the SDK addresses a line by its own id.
```

In `docs/superpowers/specs/2026-09-08-senly-studio-design.md:1301`, change roadmap row 5's last cell from `same` to `same — invoices: server lane shipped (see the Phase 5 invoices spec's As built)`.

- [ ] **Step 8: Commit the docs**

```bash
bunx oxfmt docs/superpowers/specs/2026-09-26-studio-invoices-phase5-design.md docs/superpowers/specs/2026-09-08-senly-studio-design.md
git add docs/superpowers/specs/2026-09-26-studio-invoices-phase5-design.md docs/superpowers/specs/2026-09-08-senly-studio-design.md
git commit -m "docs(studio): record the invoice lane as built" -m "The pages PR builds on these routes, codes and the daysUntilDue derivation, so they are written down where the design lives."
```

**Gate (Main):** push `feat/studio-invoices-lane`, open the PR to `dev`, wait for green CI, merge. PR D starts from the merged `dev`.

---

## PR D: Invoice pages and nav (`feat/studio-invoices-pages`)

**Branch:** `feat/studio-invoices-pages`, created from the latest `origin/dev` after PR C merged. Worktree `~/Work/senly-wt/studio-invoices-pages`; every path below is relative to that worktree root, and every command runs from it unless it says `cd`.

**Order:** D1 and D2 touch disjoint files and may run in parallel; D3 needs both; D4 needs D3; D5 is the gate.

**Contract deviations (agreed with Main):**

1. The five `LANE_COPY` entries in `packages/studio/ui/src/lib/domain-errors.ts` land in **PR C's contract task**, not here. `LANE_COPY` is `Record<DomainErrorCode, LaneCopy>` (`domain-errors.ts:12`), which is exhaustive, and `packages/studio`'s `check-types` script runs `tsc -p ui/tsconfig.json`, so C's CI would fail without them. Phase 4 task B1 did the same. PR D adds only `isStaleInvoiceWrite` to that file.
2. `invoiceActionsFor` returns `InvoiceActionOffer[]` = `{ action: InvoiceAction; disabledReason: string | null }[]`, not a bare `InvoiceAction[]`. The contract left the return shape to this section, and a disabled-with-reason Finalize needs the reason to travel with the action.
3. Files the contract did not list: `routes/invoices/write-form.ts` (pure form logic, tested), `CustomerSelect` and `LinePricePicker` in `components/catalog-pickers.tsx`, three new exports in `routes/prices/price-form.ts`, one rule in `routes/domain.css`.
4. The `DomainErrorPanel` back-link lands in D3, not D1: `<Link to="/invoices">` does not type-check until the route is registered.

**Consumes from PR C** (`packages/studio/src/lanes/domain/contract.ts`, confirmed with the lane writer):

- Values: `invoiceStatusSchema`, `invoiceListSchema`, `invoiceDetailSchema`, `invoiceSummarySchema`, `invoiceLineSchema`, `invoiceLineDeletedSchema`, `encodeInvoiceListQuery`.
- Types: `InvoiceStatus`, `InvoiceCollectionMethod`, `InvoiceSummary` (`{ id, number, status, customerId, customerName: string | null, collectionMethod, currency, total, amountDue, dueDate, createdAt }`), `InvoiceFull` (summary + `description, subscriptionId, subtotal, tax, discount, amountPaid, daysUntilDue, periodStart, periodEnd, finalizedAt, paidAt, voidedAt, markedUncollectibleAt`), `InvoiceLine` (`{ id, description: string, quantity, unitAmount, amount, taxAmount, discountAmount, priceId: string | null, periodStart, periodEnd }`), `InvoiceDetail` (`{ invoice, lines, paymentIntents: PaymentIntentSummary[], timeline: EventSummary[] }`), `InvoiceList`, `InvoiceListQuery`, `InvoiceListQueryInput`, `InvoiceCreateInputDraft`, `InvoiceUpdateInput`, `InvoiceLineCreateInputDraft` (no `invoice_id`), `InvoiceLineUpdateInput`, `InvoiceLineDeleted`, and the five new `DomainErrorCode` members.
- Routes under `/api/studio/domain`: `GET|POST /invoices`, `GET|PUT /invoices/:id`, `POST /invoices/:id/finalize|void|mark_uncollectible`, `POST /invoices/:id/lines`, `PUT|DELETE /invoices/:id/lines/:lineId`. Create and line create answer 201; invoice writes answer `InvoiceSummary`, line create/update `InvoiceLine`, line delete `InvoiceLineDeleted`.
- `customerName` already falls back to the email's local part or the phone; it is null only when the customer has none of them. `daysUntilDue` is non-null only on a DRAFT `SEND_INVOICE` invoice.

**Consumes from PR B** (fixture, for the browser passes): INV-1004 `in_40060000-0003-4000-8000-0000005b8d83` and INV-1012 `in_40060000-000b-4000-8000-0000005b8d8b` are the two drafts, both `CHARGE_AUTOMATICALLY`. INV-1004's lines are Hardware Reader ×1 (`il_18000003`, price `price_40030000-0005-4000-8000-0000002dc6c5`, unit 850 000, product VAT 16) and "Courier delivery, Nairobi" (`il_18000004`, free text); its totals are subtotal 885 000, tax 136 000, total 1 021 000. Every other product has VAT 0. Statuses by number (`seed.ts:1029-1050`): Draft 1004, 1012; Open 1003, 1008, 1010, 1014, 1018; Void 1005, 1015; Uncollectible 1007, 1019; the rest Paid. Invoice ids grow with the number, so the newest-first list runs INV-1020 down to INV-1001.

**Files:**

- Modify: `packages/studio/ui/src/lib/domain-client.ts`, `packages/studio/ui/src/lib/queries.ts`, `packages/studio/ui/src/lib/domain-errors.ts`
- Modify: `packages/studio/ui/src/routes/prices/price-form.ts` (three `export` keywords)
- Modify: `packages/studio/ui/src/components/catalog-pickers.tsx`
- Modify: `packages/studio/ui/src/routes/customers/errors.tsx`, `packages/studio/ui/src/routes/customers/detail.tsx`
- Modify: `packages/studio/ui/src/router.tsx`, `packages/studio/ui/src/shell/nav.ts`, `packages/studio/ui/src/routes/domain.css`
- Create: `packages/studio/ui/src/routes/invoices/search.ts`, `actions.ts`, `write-form.ts`, `list.tsx`, `detail.tsx`, `write.tsx`
- Tests: create `packages/studio/ui/tests/invoices-page.test.ts`, `invoice-actions.test.ts`, `invoice-write-form.test.ts`; modify `router-phase3.test.ts`, `customer-detail-phase3.test.ts`
- Docs: `docs/superpowers/specs/2026-09-26-studio-invoices-phase5-design.md`, `docs/superpowers/specs/2026-09-08-senly-studio-design.md`

**Produces** (only PR D consumes these; listed so each task knows its neighbours' names):

- `DomainClient`: `listInvoices`, `getInvoice`, `createInvoice`, `updateInvoice`, `finalizeInvoice`, `voidInvoice`, `markInvoiceUncollectible`, `createInvoiceLine`, `updateInvoiceLine`, `deleteInvoiceLine`.
- `studioQueryKeys.domain.invoices(clientId, query)`, `.invoice(clientId, id)`; hooks `useInvoiceList`, `useInvoice`, `useCreateInvoice`, `useUpdateInvoice`, `useFinalizeInvoice`, `useVoidInvoice`, `useMarkInvoiceUncollectible`, `useCreateInvoiceLine`, `useUpdateInvoiceLine`, `useDeleteInvoiceLine`.
- `isStaleInvoiceWrite(error: Error): boolean` in `lib/domain-errors.ts`.
- `invoicesSearchSchema`, `InvoicesSearch`, `initialInvoicesSearch`, `invoiceQueryFromSearch`, `PAGE_SIZES` in `routes/invoices/search.ts`.
- `InvoiceAction`, `InvoiceActionOffer`, `FINALIZE_NEEDS_LINES`, `invoiceActionsFor` in `routes/invoices/actions.ts`.
- Form logic in `routes/invoices/write-form.ts` (D2 lists the names).
- `CustomerSelect`, `LinePricePicker` in `components/catalog-pickers.tsx`.
- `INVOICE_STATUSES`, `InvoiceStatusBadge`, `InvoiceDetailPage` in `detail.tsx`; `InvoicesListPage` in `list.tsx`; `InvoiceCreateSheet`, `InvoiceEditSheet`, `InvoiceLineSheet`, `InvoiceFinalActionDialog`, `InvoiceLineRemoveDialog` in `write.tsx`.

**Commands used throughout:**

- One UI test file: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/<file>`
- UI types: `bunx tsc -p packages/studio/ui/tsconfig.json --noEmit`
- Lint: `bunx oxlint packages/studio` (exit 0; warnings are the standing baseline)
- Format before every commit: `bunx oxfmt <changed files>`
- Commits: message `Main` for "index granted" first; `git add <exact files>`; never `--no-verify`.

**Browser pass setup** (D3, D4 and D5 each start from this; connector ports must be 4983–4993 and 4983 is the user's):

1. `cd apps/studio-fixture && bun run up && bun run seed`. The seed summary lists `invoice_line_items` with a non-zero count. If `docker` answers "permission denied", the README's `newgrp docker` note applies.
2. Start the connector as a named `bash` service: `name: "invoices-connector"`, `ready: { log: "Dev UI pairing" }`, command `bunx senly-studio ./apps/studio-fixture/src/senly.ts --port 4986 --no-open --dev-ui 4502`. For the read-only check add `--read-only`.
3. Start vite as a named `bash` service: `name: "invoices-vite"`, `cwd: "packages/studio"`, `env: { STUDIO_CONNECTOR_PORT: "4986" }`, `ready: { port: 4502 }`, command `bunx vite ui --port 4502 --strictPort`.
4. Read `proc://invoices-connector`; the URL after `Dev UI pairing:` is the one to open.
5. Server-side probes use `docker exec senly-studio-fixture-pg psql -U postgres -d senly_studio -Atc "<sql>"`.
6. Drive Studio with the `browser` prelude in JS eval, in a uniquely named tab opened on the pairing URL. Navigate by clicking (`await tab.click('role/link[name="Invoices"]')`) or with `tab.pushState(path)`; never inject state or stub responses. Switch theme with the shell's own theme control.
7. Afterwards: `cd apps/studio-fixture && bun run seed` to restore the rows, then kill both services (`proc://invoices-connector/kill`, `proc://invoices-vite/kill`).

Every browser pass reports each measurement with its value. Anything not exercised is reported as "not verified".

---

### Task D1: Invoices client, queries, URL state and the stale-write rule

**Files:**

- Modify: `packages/studio/ui/src/lib/domain-client.ts:3-45` (value imports), `:46-95` (type imports), `:241` (type, after `deleteDiscount`), `:342` (two path helpers), `:577` (implementation, after `deleteDiscount`)
- Modify: `packages/studio/ui/src/lib/queries.ts:19-67` (type imports), `:86` (import), `:222-227` (keys, after `discount`), `:843` (hooks, after `useDeleteDiscount`)
- Modify: `packages/studio/ui/src/lib/domain-errors.ts:119` (append)
- Create: `packages/studio/ui/src/routes/invoices/search.ts`
- Test: `packages/studio/ui/tests/invoices-page.test.ts` (create; mirrors `tests/discounts-page.test.ts`)

**Interfaces:**

- Consumes: the PR C names in the section header.
- Produces:

```ts
// DomainClient
listInvoices(query: InvoiceListQueryInput, signal?: AbortSignal): Promise<InvoiceList>;
getInvoice(id: string, signal?: AbortSignal): Promise<InvoiceDetail>;
createInvoice(input: InvoiceCreateInputDraft, signal?: AbortSignal): Promise<InvoiceSummary>;
updateInvoice(id: string, patch: InvoiceUpdateInput, signal?: AbortSignal): Promise<InvoiceSummary>;
finalizeInvoice(id: string, signal?: AbortSignal): Promise<InvoiceSummary>;
voidInvoice(id: string, signal?: AbortSignal): Promise<InvoiceSummary>;
markInvoiceUncollectible(id: string, signal?: AbortSignal): Promise<InvoiceSummary>;
createInvoiceLine(invoiceId: string, input: InvoiceLineCreateInputDraft, signal?: AbortSignal): Promise<InvoiceLine>;
updateInvoiceLine(invoiceId: string, lineId: string, patch: InvoiceLineUpdateInput, signal?: AbortSignal): Promise<InvoiceLine>;
deleteInvoiceLine(invoiceId: string, lineId: string, signal?: AbortSignal): Promise<InvoiceLineDeleted>;

// queries.ts
useInvoiceList(client, query: InvoiceListQueryInput): UseQueryResult<InvoiceList, Error>;
useInvoice(client, id: string): UseQueryResult<InvoiceDetail, Error>;
useCreateInvoice(client): UseMutationResult<InvoiceSummary, Error, InvoiceCreateInputDraft>;
useUpdateInvoice(client, id): UseMutationResult<InvoiceSummary, Error, InvoiceUpdateInput>;
useFinalizeInvoice(client, id), useVoidInvoice(client, id), useMarkInvoiceUncollectible(client, id): UseMutationResult<InvoiceSummary, Error, void>;
useCreateInvoiceLine(client, invoiceId): UseMutationResult<InvoiceLine, Error, InvoiceLineCreateInputDraft>;
useUpdateInvoiceLine(client, invoiceId): UseMutationResult<InvoiceLine, Error, { lineId: string; patch: InvoiceLineUpdateInput }>;
useDeleteInvoiceLine(client, invoiceId): UseMutationResult<InvoiceLineDeleted, Error, string>;
```

Every invoice mutation invalidates `studioQueryKeys.domain.all(client.id)` on success, and also on an error `isStaleInvoiceWrite` accepts, so a detail whose draft was finalized elsewhere reloads (spec § Error handling).

- [ ] **Step 1: Write the failing tests**

Create `packages/studio/ui/tests/invoices-page.test.ts`:

```ts
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConnectorClient } from "../src/lib/connector";
import { ConnectorError } from "../src/lib/connector";
import { createDomainClient, DomainLaneError } from "../src/lib/domain-client";
import { isStaleInvoiceWrite } from "../src/lib/domain-errors";
import {
	initialInvoicesSearch,
	invoiceQueryFromSearch,
	invoicesSearchSchema,
} from "../src/routes/invoices/search";

const PAIRING = { token: "tok-abcdef0123456789", port: 4983 };

const CONNECTOR: ConnectorClient = {
	id: "4983:tok-abcd",
	baseUrl: "http://127.0.0.1:4983",
	target: "http://127.0.0.1:4983",
	handshake: () => Promise.reject(new Error("the client never handshakes")),
};

const BASE = "http://127.0.0.1:4983/api/studio/domain";
const ID = "in_40060000-0003-4000-8000-0000005b8d83";
const LINE_ID = "il_18000003";
const CUSTOMER = "cus_40010000-0000-4000-8000-000000000004";

const INVOICE = {
	id: ID,
	number: "INV-1004",
	status: "DRAFT",
	customerId: CUSTOMER,
	customerName: "Amina Otieno",
	collectionMethod: "CHARGE_AUTOMATICALLY",
	currency: "KES",
	total: 1_021_000,
	amountDue: 1_021_000,
	dueDate: null,
	createdAt: "2026-06-01T00:00:00.000Z",
};

const LINE = {
	id: LINE_ID,
	description: "Hardware Reader",
	quantity: 1,
	unitAmount: 850_000,
	amount: 850_000,
	taxAmount: 136_000,
	discountAmount: 0,
	priceId: "price_40030000-0005-4000-8000-0000002dc6c5",
	periodStart: null,
	periodEnd: null,
};

const answer = (body: unknown, status = 200): Response =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

/** Stands in for the network and keeps every request the call made. */
const stubFetch = (response: Response) => {
	const calls: [string, RequestInit][] = [];
	vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
		calls.push([url, init]);
		return Promise.resolve(response.clone());
	});
	return calls;
};

/**
 * The one request the call made. Absent means the client never reached fetch,
 * which would otherwise read as a passing assertion against `undefined`.
 */
const onlyCall = (calls: [string, RequestInit][]): [string, RequestInit] => {
	expect(calls).toHaveLength(1);
	const [call] = calls;
	if (call === undefined) throw new Error("the client never called fetch");
	return call;
};

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("invoicesSearchSchema", () => {
	it("heals a hand-edited url to the first unfiltered page", () => {
		// 21 characters is past the lane's cap on a number, which would answer
		// invalid_query instead of a page.
		expect(
			invoicesSearchSchema.parse({
				limit: "7",
				status: "SENT",
				customer: "",
				number: `INV-${"9".repeat(17)}`,
			}),
		).toEqual(initialInvoicesSearch);
	});

	it("keeps the page, filters and number a shared link carries", () => {
		expect(
			invoicesSearchSchema.parse({
				limit: "50",
				starting_after: ID,
				page: "2",
				status: "OPEN",
				customer: CUSTOMER,
				number: "INV-1003",
			}),
		).toEqual({
			limit: 50,
			starting_after: ID,
			page: 2,
			status: "OPEN",
			customer: CUSTOMER,
			number: "INV-1003",
		});
	});
});

describe("invoiceQueryFromSearch", () => {
	it("trims the number and drops a blank one", () => {
		expect(
			invoiceQueryFromSearch({
				...initialInvoicesSearch,
				number: " INV-1004 ",
			}),
		).toMatchObject({ number: "INV-1004" });
		// The lane rejects `number: ""`, so a cleared box must drop the key.
		expect(
			invoiceQueryFromSearch({ ...initialInvoicesSearch, number: "   " }),
		).not.toHaveProperty("number");
	});

	it("sends status and customer only when the list is filtered by them", () => {
		const unfiltered = invoiceQueryFromSearch(initialInvoicesSearch);
		expect(unfiltered).not.toHaveProperty("status");
		expect(unfiltered).not.toHaveProperty("customer");
		expect(
			invoiceQueryFromSearch({
				...initialInvoicesSearch,
				status: "DRAFT",
				customer: CUSTOMER,
			}),
		).toMatchObject({ status: "DRAFT", customer: CUSTOMER });
	});
});

describe("domain client invoices", () => {
	it("lists through the invoices route with every filter encoded", async () => {
		const calls = stubFetch(answer({ data: [INVOICE], hasMore: false }));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(
			client.listInvoices({
				limit: 25,
				status: "DRAFT",
				customer: CUSTOMER,
				number: "INV-1004",
			}),
		).resolves.toMatchObject({ data: [{ id: ID }], hasMore: false });

		const [url] = onlyCall(calls);
		const sent = new URL(url);
		expect(sent.pathname).toBe("/api/studio/domain/invoices");
		expect(Object.fromEntries(sent.searchParams)).toEqual({
			limit: "25",
			status: "DRAFT",
			customer: CUSTOMER,
			number: "INV-1004",
		});
	});

	it("posts each status action to its own path with no body", async () => {
		const client = createDomainClient(CONNECTOR, PAIRING);
		const actions = [
			[() => client.finalizeInvoice(ID), "finalize"],
			[() => client.voidInvoice(ID), "void"],
			[() => client.markInvoiceUncollectible(ID), "mark_uncollectible"],
		] as const;

		for (const [act, path] of actions) {
			const calls = stubFetch(answer({ ...INVOICE, status: "OPEN" }));
			await expect(act()).resolves.toMatchObject({ id: ID, status: "OPEN" });
			const [url, init] = onlyCall(calls);
			expect([url, init.method, init.body]).toEqual([
				`${BASE}/invoices/${ID}/${path}`,
				"POST",
				undefined,
			]);
			// A bodyless request with a content-type is one the connector has to
			// guess about.
			expect(init.headers).not.toHaveProperty("content-type");
		}
	});

	it("updates the invoice with a PUT on its path", async () => {
		const calls = stubFetch(answer({ ...INVOICE }));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await client.updateInvoice(ID, { description: "Q3" });

		const [url, init] = onlyCall(calls);
		expect([url, init.method, JSON.parse(String(init.body))]).toEqual([
			`${BASE}/invoices/${ID}`,
			"PUT",
			{ description: "Q3" },
		]);
	});

	it("adds a line under its invoice without naming the invoice in the body", async () => {
		const calls = stubFetch(answer(LINE, 201));
		const client = createDomainClient(CONNECTOR, PAIRING);
		const input = {
			description: "Hardware Reader",
			quantity: 1,
			unit_amount: 850_000,
			price_id: LINE.priceId,
		};

		await expect(client.createInvoiceLine(ID, input)).resolves.toEqual(LINE);

		const [url, init] = onlyCall(calls);
		expect([url, init.method, JSON.parse(String(init.body))]).toEqual([
			`${BASE}/invoices/${ID}/lines`,
			"POST",
			input,
		]);
	});

	it("edits and removes a line on the line's own path", async () => {
		const client = createDomainClient(CONNECTOR, PAIRING);

		const updated = stubFetch(answer({ ...LINE, quantity: 2 }));
		await client.updateInvoiceLine(ID, LINE_ID, { quantity: 2 });
		const [url, init] = onlyCall(updated);
		expect([url, init.method, JSON.parse(String(init.body))]).toEqual([
			`${BASE}/invoices/${ID}/lines/${LINE_ID}`,
			"PUT",
			{ quantity: 2 },
		]);

		const deleted = stubFetch(answer({ id: LINE_ID, deleted: true }));
		await expect(client.deleteInvoiceLine(ID, LINE_ID)).resolves.toEqual({
			id: LINE_ID,
			deleted: true,
		});
		const [deleteUrl, deleteInit] = onlyCall(deleted);
		expect([deleteUrl, deleteInit.method, deleteInit.body]).toEqual([
			`${BASE}/invoices/${ID}/lines/${LINE_ID}`,
			"DELETE",
			undefined,
		]);
	});

	it("turns an unknown_invoice 404 into a DomainLaneError", async () => {
		stubFetch(
			answer({ code: "unknown_invoice", message: "No such invoice." }, 404),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		const failure = await client.getInvoice(ID).catch((error) => error);
		expect(failure).toBeInstanceOf(DomainLaneError);
		expect(failure).toMatchObject({ code: "unknown_invoice", status: 404 });
	});
});

describe("isStaleInvoiceWrite", () => {
	it("reloads for a write the invoice's new state refused", () => {
		for (const code of [
			"invoice_not_draft",
			"invoice_status_changed",
			"unknown_invoice_line",
		] as const) {
			expect(isStaleInvoiceWrite(new DomainLaneError(code, "x", 409))).toBe(
				true,
			);
		}
	});

	it("leaves every other failure to the toast alone", () => {
		expect(
			isStaleInvoiceWrite(new DomainLaneError("invalid_input", "x", 400)),
		).toBe(false);
		// No lines is the reader's to fix on the same page, not a stale page.
		expect(
			isStaleInvoiceWrite(
				new DomainLaneError("invoice_has_no_lines", "x", 400),
			),
		).toBe(false);
		expect(isStaleInvoiceWrite(new ConnectorError("unreachable", "x"))).toBe(
			false,
		);
	});
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/invoices-page.test.ts`
Expected: FAIL, `Failed to resolve import "../src/routes/invoices/search"`.

- [ ] **Step 3: Create `packages/studio/ui/src/routes/invoices/search.ts`**

```ts
import * as z from "zod";

import {
	DOMAIN_LIST_LIMIT_DEFAULT,
	invoiceStatusSchema,
} from "../../../../src/lanes/domain/contract";
import type { InvoiceListQuery } from "../../../../src/lanes/domain/contract";
import { cursorSearchFields } from "../../lib/cursor-pager";

/**
 * The invoices list keeps its whole state in the URL, so a shared link or a
 * reload reproduces the exact page. Every field self-heals with `.catch(...)`,
 * so a hand-edited URL degrades to the first unfiltered page; the paging model
 * is `lib/cursor-pager.ts`'s.
 */
export const PAGE_SIZES = [25, 50, 100] as const;

const isPageSize = (value: number): boolean =>
	PAGE_SIZES.some((size) => size === value);

/** `invoiceListQuerySchema`'s own cap on `number`, measured after trimming. */
const NUMBER_TERM_MAX = 20;

export const invoicesSearchSchema = z.object({
	// Held to the picker's sizes, not the lane's range: a limit the select
	// has no item for would leave it showing nothing.
	limit: z.coerce
		.number()
		.int()
		.refine(isPageSize)
		.catch(DOMAIN_LIST_LIMIT_DEFAULT),
	...cursorSearchFields,
	status: invoiceStatusSchema.optional().catch(undefined),
	/** One customer's invoices, by public id. */
	customer: z.string().min(1).optional().catch(undefined),
	/**
	 * Exact invoice number, as typed; trimmed only on its way to the lane.
	 * Held to the lane's cap on the trimmed term, so an over-long hand-edited
	 * number heals to no search instead of an invalid_query.
	 */
	number: z
		.string()
		.refine((term) => term.trim().length <= NUMBER_TERM_MAX)
		.default("")
		.catch(""),
});

export type InvoicesSearch = z.infer<typeof invoicesSearchSchema>;

/** The search an invoices link starts from: first page, no filter. */
export const initialInvoicesSearch: InvoicesSearch = {
	limit: DOMAIN_LIST_LIMIT_DEFAULT,
	number: "",
};

export const invoiceQueryFromSearch = (
	search: InvoicesSearch,
): InvoiceListQuery => {
	const query: InvoiceListQuery = {
		limit: search.limit,
		startingAfter: search.starting_after,
		endingBefore: search.ending_before,
	};
	if (search.status !== undefined) query.status = search.status;
	if (search.customer !== undefined) query.customer = search.customer;
	const term = search.number.trim();
	// An empty box is no search: the lane's schema rejects `""`.
	if (term !== "") query.number = term;
	return query;
};
```

- [ ] **Step 4: Append `isStaleInvoiceWrite`** to `packages/studio/ui/src/lib/domain-errors.ts` after `explainDomainError` (`:119`):

```ts
/**
 * An invoice write refused because the invoice moved on under the page: the
 * API or another tab finalized, voided or edited it first. The page reloads
 * the invoice rather than keep a form that can only fail again.
 */
const STALE_INVOICE_CODES: ReadonlySet<DomainErrorCode> = new Set([
	"invoice_not_draft",
	"invoice_status_changed",
	"unknown_invoice_line",
]);

export const isStaleInvoiceWrite = (error: Error): boolean =>
	error instanceof DomainLaneError && STALE_INVOICE_CODES.has(error.code);
```

- [ ] **Step 5: Extend the domain client** (`packages/studio/ui/src/lib/domain-client.ts`)

Add to the value import list at `:3-45`, alphabetically: `encodeInvoiceListQuery`, `invoiceDetailSchema`, `invoiceLineDeletedSchema`, `invoiceLineSchema`, `invoiceListSchema`, `invoiceSummarySchema`. Add to the type import list at `:46-95`: `InvoiceCreateInputDraft`, `InvoiceDetail`, `InvoiceLine`, `InvoiceLineCreateInputDraft`, `InvoiceLineDeleted`, `InvoiceLineUpdateInput`, `InvoiceList`, `InvoiceListQueryInput`, `InvoiceSummary`, `InvoiceUpdateInput`.

Insert in `DomainClient` after `deleteDiscount` (`:241`):

```ts
	listInvoices(
		query: InvoiceListQueryInput,
		signal?: AbortSignal,
	): Promise<InvoiceList>;
	getInvoice(id: string, signal?: AbortSignal): Promise<InvoiceDetail>;
	/** Always a draft with no lines: lines are added one at a time. */
	createInvoice(
		input: InvoiceCreateInputDraft,
		signal?: AbortSignal,
	): Promise<InvoiceSummary>;
	updateInvoice(
		id: string,
		patch: InvoiceUpdateInput,
		signal?: AbortSignal,
	): Promise<InvoiceSummary>;
	finalizeInvoice(id: string, signal?: AbortSignal): Promise<InvoiceSummary>;
	/** Final: a voided invoice can't be reopened. */
	voidInvoice(id: string, signal?: AbortSignal): Promise<InvoiceSummary>;
	/** Final, and only from Open. */
	markInvoiceUncollectible(
		id: string,
		signal?: AbortSignal,
	): Promise<InvoiceSummary>;
	/** The SDK recalculates the invoice's totals in the same write. */
	createInvoiceLine(
		invoiceId: string,
		input: InvoiceLineCreateInputDraft,
		signal?: AbortSignal,
	): Promise<InvoiceLine>;
	updateInvoiceLine(
		invoiceId: string,
		lineId: string,
		patch: InvoiceLineUpdateInput,
		signal?: AbortSignal,
	): Promise<InvoiceLine>;
	deleteInvoiceLine(
		invoiceId: string,
		lineId: string,
		signal?: AbortSignal,
	): Promise<InvoiceLineDeleted>;
```

Insert between `request`'s closing `};` (`:341`) and `return {` (`:343`):

```ts
const invoicePath = (id: string): string =>
	`${DOMAIN_LANE_BASE}/invoices/${encodeURIComponent(id)}`;
const linePath = (invoiceId: string, lineId: string): string =>
	`${invoicePath(invoiceId)}/lines/${encodeURIComponent(lineId)}`;
```

Insert after `deleteDiscount`'s implementation (`:571-577`), before the returned object's closing `};`:

```ts
		listInvoices: (query, signal) => {
			const encoded = encodeInvoiceListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/invoices${encoded === "" ? "" : `?${encoded}`}`,
				invoiceListSchema,
				signal,
			);
		},
		getInvoice: (id, signal) =>
			request(invoicePath(id), invoiceDetailSchema, signal),
		createInvoice: (input, signal) =>
			request(`${DOMAIN_LANE_BASE}/invoices`, invoiceSummarySchema, signal, {
				method: "POST",
				body: input,
			}),
		updateInvoice: (id, patch, signal) =>
			request(invoicePath(id), invoiceSummarySchema, signal, {
				method: "PUT",
				body: patch,
			}),
		// Action paths without a body, as the products' archive: the lane
		// journals each under the op the reader meant.
		finalizeInvoice: (id, signal) =>
			request(`${invoicePath(id)}/finalize`, invoiceSummarySchema, signal, {
				method: "POST",
			}),
		voidInvoice: (id, signal) =>
			request(`${invoicePath(id)}/void`, invoiceSummarySchema, signal, {
				method: "POST",
			}),
		markInvoiceUncollectible: (id, signal) =>
			request(
				`${invoicePath(id)}/mark_uncollectible`,
				invoiceSummarySchema,
				signal,
				{ method: "POST" },
			),
		createInvoiceLine: (invoiceId, input, signal) =>
			request(`${invoicePath(invoiceId)}/lines`, invoiceLineSchema, signal, {
				method: "POST",
				body: input,
			}),
		updateInvoiceLine: (invoiceId, lineId, patch, signal) =>
			request(linePath(invoiceId, lineId), invoiceLineSchema, signal, {
				method: "PUT",
				body: patch,
			}),
		deleteInvoiceLine: (invoiceId, lineId, signal) =>
			request(linePath(invoiceId, lineId), invoiceLineDeletedSchema, signal, {
				method: "DELETE",
			}),
```

- [ ] **Step 6: Extend the queries** (`packages/studio/ui/src/lib/queries.ts`)

Add to the type import list at `:19-67`: `InvoiceCreateInputDraft`, `InvoiceDetail`, `InvoiceLine`, `InvoiceLineCreateInputDraft`, `InvoiceLineDeleted`, `InvoiceLineUpdateInput`, `InvoiceList`, `InvoiceListQueryInput`, `InvoiceSummary`, `InvoiceUpdateInput`. After `import type { DomainClient } from "./domain-client";` (`:86`) add:

```ts
import { isStaleInvoiceWrite } from "./domain-errors";
```

Insert in `studioQueryKeys.domain` after `discount` (`:222-227`):

```ts
		invoices: (clientId: string, query: InvoiceListQueryInput): unknown[] => [
			"domain",
			clientId,
			"invoices",
			query,
		],
		invoice: (clientId: string, id: string): unknown[] => [
			"domain",
			clientId,
			"invoice",
			id,
		],
```

Insert after `useDeleteDiscount` (`:832-843`):

```ts
// Every invoice write drops the lane root: totals move on the list, the
// customer's invoices card and the detail at once. A write refused because
// the invoice moved on under the page drops it too, so the detail reloads
// into what the invoice allows now.
const useInvoiceWrite = <TData, TVariables>(
	client: DomainClient,
	mutationFn: (variables: TVariables) => Promise<TData>,
): UseMutationResult<TData, Error, TVariables> => {
	const queryClient = useQueryClient();
	const refresh = () =>
		queryClient.invalidateQueries({
			queryKey: studioQueryKeys.domain.all(client.id),
		});
	return useMutation({
		mutationFn,
		onSuccess: refresh,
		onError: (error) => {
			if (isStaleInvoiceWrite(error)) void refresh();
		},
	});
};

export const useInvoiceList = (
	client: DomainClient,
	query: InvoiceListQueryInput,
): UseQueryResult<InvoiceList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.invoices(client.id, query),
		queryFn: ({ signal }) => client.listInvoices(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useInvoice = (
	client: DomainClient,
	id: string,
): UseQueryResult<InvoiceDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.invoice(client.id, id),
		queryFn: ({ signal }) => client.getInvoice(id, signal),
		staleTime: 5_000,
		retry: retryTransportOnly,
	});

export const useCreateInvoice = (
	client: DomainClient,
): UseMutationResult<InvoiceSummary, Error, InvoiceCreateInputDraft> =>
	useInvoiceWrite<InvoiceSummary, InvoiceCreateInputDraft>(client, (input) =>
		client.createInvoice(input),
	);

export const useUpdateInvoice = (
	client: DomainClient,
	id: string,
): UseMutationResult<InvoiceSummary, Error, InvoiceUpdateInput> =>
	useInvoiceWrite<InvoiceSummary, InvoiceUpdateInput>(client, (patch) =>
		client.updateInvoice(id, patch),
	);

export const useFinalizeInvoice = (
	client: DomainClient,
	id: string,
): UseMutationResult<InvoiceSummary, Error, void> =>
	useInvoiceWrite<InvoiceSummary, void>(client, () =>
		client.finalizeInvoice(id),
	);

export const useVoidInvoice = (
	client: DomainClient,
	id: string,
): UseMutationResult<InvoiceSummary, Error, void> =>
	useInvoiceWrite<InvoiceSummary, void>(client, () => client.voidInvoice(id));

export const useMarkInvoiceUncollectible = (
	client: DomainClient,
	id: string,
): UseMutationResult<InvoiceSummary, Error, void> =>
	useInvoiceWrite<InvoiceSummary, void>(client, () =>
		client.markInvoiceUncollectible(id),
	);

export const useCreateInvoiceLine = (
	client: DomainClient,
	invoiceId: string,
): UseMutationResult<InvoiceLine, Error, InvoiceLineCreateInputDraft> =>
	useInvoiceWrite<InvoiceLine, InvoiceLineCreateInputDraft>(client, (input) =>
		client.createInvoiceLine(invoiceId, input),
	);

type LinePatch = { lineId: string; patch: InvoiceLineUpdateInput };

export const useUpdateInvoiceLine = (
	client: DomainClient,
	invoiceId: string,
): UseMutationResult<InvoiceLine, Error, LinePatch> =>
	useInvoiceWrite<InvoiceLine, LinePatch>(client, ({ lineId, patch }) =>
		client.updateInvoiceLine(invoiceId, lineId, patch),
	);

export const useDeleteInvoiceLine = (
	client: DomainClient,
	invoiceId: string,
): UseMutationResult<InvoiceLineDeleted, Error, string> =>
	useInvoiceWrite<InvoiceLineDeleted, string>(client, (lineId) =>
		client.deleteInvoiceLine(invoiceId, lineId),
	);
```

- [ ] **Step 7: Run the tests to verify they pass**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/invoices-page.test.ts`
Expected: PASS, 12 tests.

- [ ] **Step 8: Types and lint.** `bunx tsc -p packages/studio/ui/tsconfig.json --noEmit` → exit 0. `bunx oxlint packages/studio` → exit 0.

- [ ] **Step 9: Commit**

```bash
bunx oxfmt packages/studio/ui/src/lib/domain-client.ts packages/studio/ui/src/lib/queries.ts packages/studio/ui/src/lib/domain-errors.ts packages/studio/ui/src/routes/invoices/search.ts packages/studio/ui/tests/invoices-page.test.ts
git add packages/studio/ui/src/lib/domain-client.ts packages/studio/ui/src/lib/queries.ts packages/studio/ui/src/lib/domain-errors.ts packages/studio/ui/src/routes/invoices/search.ts packages/studio/ui/tests/invoices-page.test.ts
git commit -m "feat(studio): invoices client, queries and url state" -m "The invoice pages need typed calls for the lane's ten invoice ops. A write refused because the invoice left draft under the page reloads the invoice instead of leaving a form that fails again."
```

---

### Task D2: Invoice actions and form logic

**Files:**

- Create: `packages/studio/ui/src/routes/invoices/actions.ts`, `packages/studio/ui/src/routes/invoices/write-form.ts`
- Modify: `packages/studio/ui/src/routes/prices/price-form.ts:218` (`majorText`), `:246` (`INTEGER_MAX`), `:248` (`AMOUNT_TOO_LARGE`): add `export`, nothing else
- Test: `packages/studio/ui/tests/invoice-actions.test.ts`, `packages/studio/ui/tests/invoice-write-form.test.ts` (create; mirror `tests/discount-write-form.test.ts`)

**Interfaces:**

- Consumes: `InvoiceStatus`, `InvoiceCollectionMethod`, `InvoiceFull`, `InvoiceLine`, `PriceSummary`, `InvoiceCreateInputDraft`, `InvoiceUpdateInput`, `InvoiceLineCreateInputDraft`, `InvoiceLineUpdateInput` from PR C; `toMinorUnits` (`price-form.ts:208`), and after Step 4 `majorText`, `INTEGER_MAX`, `AMOUNT_TOO_LARGE` from `routes/prices/price-form.ts`.
- Produces (`actions.ts`): `type InvoiceAction = "edit" | "add_line" | "finalize" | "void" | "mark_uncollectible"`; `type InvoiceActionOffer = { action: InvoiceAction; disabledReason: string | null }`; `FINALIZE_NEEDS_LINES = "add a line first"`; `invoiceActionsFor(status: InvoiceStatus, lineCount: number): InvoiceActionOffer[]`.
- Produces (`write-form.ts`): `COLLECTION_METHOD_LABELS: Record<InvoiceCollectionMethod, string>`; types `InvoiceEditValues`, `InvoiceFormValues`, `InvoiceFormErrors`, `InvoiceCreateVerdict`, `InvoiceUpdateVerdict`, `PickedPrice = { price: PriceSummary; productName: string }`, `LineFormValues`, `LineFormErrors`, `LineCreateVerdict`, `LineUpdateVerdict`; functions `emptyInvoiceForm()`, `invoiceCreateDirty(values)`, `validateInvoiceCreate(values)`, `invoiceEditForm(invoice: InvoiceFull)`, `invoiceUpdatePatch(shown, values)`, `invoiceEditDirty(shown, values)`, `emptyLineForm()`, `lineFormFrom(line: InvoiceLine)`, `withPickedPrice(values, pick: PickedPrice | null)`, `lineFormDirty(shown, values)`, `validateLineCreate(values)`, `lineUpdatePatch(shown, values)`.

Rules the tests pin:

- The machine (`packages/machines/src/invoice/invoice.machine.ts:8-27`): Draft → Finalize, Void; Open → Pay, Void, Mark uncollectible; Paid, Void, Uncollectible are final. Pay is left out (it sends an M-Pesa push). Edit and Add line exist only on a draft.
- `days_until_due` is sent only with `SEND_INVOICE`; the SDK refuses `SEND_INVOICE` without it (`invoice.schema.ts:39-47, 60-67`).
- `quantity`, `unit_amount` and `amount` are Postgres `integer` columns (`invoice-line-items.ts:18-20`); a line whose quantity × unit amount passes 2,147,483,647 is refused in the form, not by a 500.

- [ ] **Step 1: Write the failing action test**

Create `packages/studio/ui/tests/invoice-actions.test.ts`:

```ts
import { describe, expect, it } from "vitest";

import type { InvoiceStatus } from "../../src/lanes/domain/contract";
import {
	FINALIZE_NEEDS_LINES,
	invoiceActionsFor,
} from "../src/routes/invoices/actions";
import type { InvoiceActionOffer } from "../src/routes/invoices/actions";

const offered = (offers: InvoiceActionOffer[]) =>
	offers.map((offer) => offer.action);

describe("invoiceActionsFor", () => {
	it.each([0, 2])(
		"offers a draft with %i lines every authoring action",
		(lineCount) => {
			expect(offered(invoiceActionsFor("DRAFT", lineCount))).toEqual([
				"edit",
				"add_line",
				"finalize",
				"void",
			]);
		},
	);

	it("keeps finalize on an empty draft, disabled with its reason", () => {
		// The SDK refuses to finalize an invoice with no lines.
		expect(
			invoiceActionsFor("DRAFT", 0).find(
				(offer) => offer.action === "finalize",
			),
		).toEqual({ action: "finalize", disabledReason: FINALIZE_NEEDS_LINES });
	});

	it("enables every draft action once the draft has a line", () => {
		expect(
			invoiceActionsFor("DRAFT", 1).map((offer) => offer.disabledReason),
		).toEqual([null, null, null, null]);
	});

	it.each([0, 3])(
		"offers an open invoice with %i lines only void and mark uncollectible",
		(lineCount) => {
			expect(invoiceActionsFor("OPEN", lineCount)).toEqual([
				{ action: "void", disabledReason: null },
				{ action: "mark_uncollectible", disabledReason: null },
			]);
		},
	);

	it.each<[InvoiceStatus, number]>([
		["PAID", 0],
		["PAID", 2],
		["VOID", 0],
		["VOID", 2],
		["UNCOLLECTIBLE", 0],
		["UNCOLLECTIBLE", 2],
	])("offers nothing on a %s invoice with %i lines", (status, lineCount) => {
		expect(invoiceActionsFor(status, lineCount)).toEqual([]);
	});
});
```

- [ ] **Step 2: Write the failing form test**

Create `packages/studio/ui/tests/invoice-write-form.test.ts`:

```ts
import { describe, expect, it } from "vitest";

import type {
	InvoiceLine,
	PriceSummary,
} from "../../src/lanes/domain/contract";
import {
	emptyInvoiceForm,
	emptyLineForm,
	invoiceUpdatePatch,
	lineFormFrom,
	lineUpdatePatch,
	validateInvoiceCreate,
	validateLineCreate,
	withPickedPrice,
} from "../src/routes/invoices/write-form";
import type { InvoiceEditValues } from "../src/routes/invoices/write-form";

const CUSTOMER = "cus_40010000-0000-4000-8000-000000000004";
const PRICE = "price_40030000-0005-4000-8000-0000002dc6c5";

const HARDWARE_PRICE: PriceSummary = {
	id: PRICE,
	productId: "prod_40020000-0005-4000-8000-000000000005",
	unitAmount: 850_000,
	currency: "KES",
	type: "ONE_TIME",
	model: "FLAT",
	billingInterval: null,
	billingIntervalCount: null,
	active: true,
	archivedAt: null,
	isDefault: true,
	createdAt: "2026-06-01T00:00:00.000Z",
};

const HARDWARE_LINE: InvoiceLine = {
	id: "il_18000003",
	description: "Hardware Reader",
	quantity: 1,
	unitAmount: 850_000,
	amount: 850_000,
	taxAmount: 136_000,
	discountAmount: 0,
	priceId: PRICE,
	periodStart: null,
	periodEnd: null,
};

const CHARGE: InvoiceEditValues = {
	collectionMethod: "CHARGE_AUTOMATICALLY",
	daysUntilDue: "30",
	description: "",
};

const SEND: InvoiceEditValues = {
	collectionMethod: "SEND_INVOICE",
	daysUntilDue: "14",
	description: "September",
};

const DAYS = "Enter a whole number of days, 1 or more";

describe("validateInvoiceCreate", () => {
	it("asks for a customer before anything is sent", () => {
		expect(validateInvoiceCreate(emptyInvoiceForm())).toEqual({
			state: "invalid",
			errors: { customer: "Choose a customer" },
		});
	});

	it("never sends the hidden days box with Charge automatically", () => {
		expect(
			validateInvoiceCreate({
				...emptyInvoiceForm(),
				customerId: CUSTOMER,
				daysUntilDue: "1.5",
				description: "  ",
			}),
		).toEqual({
			state: "ready",
			input: {
				customer_id: CUSTOMER,
				collection_method: "CHARGE_AUTOMATICALLY",
			},
		});
	});

	it("sends whole days with Send invoice and refuses anything else", () => {
		const values = {
			...emptyInvoiceForm(),
			customerId: CUSTOMER,
			collectionMethod: "SEND_INVOICE" as const,
			description: " September ",
		};
		expect(validateInvoiceCreate({ ...values, daysUntilDue: "14" })).toEqual({
			state: "ready",
			input: {
				customer_id: CUSTOMER,
				collection_method: "SEND_INVOICE",
				days_until_due: 14,
				description: "September",
			},
		});
		for (const days of ["1.5", "0", ""]) {
			expect(validateInvoiceCreate({ ...values, daysUntilDue: days })).toEqual({
				state: "invalid",
				errors: { daysUntilDue: DAYS },
			});
		}
	});
});

describe("invoiceUpdatePatch", () => {
	it("sends the days with a switch to Send invoice, as the SDK requires", () => {
		expect(
			invoiceUpdatePatch(CHARGE, {
				...CHARGE,
				collectionMethod: "SEND_INVOICE",
			}),
		).toEqual({
			state: "ready",
			input: { collection_method: "SEND_INVOICE", days_until_due: 30 },
		});
	});

	it("sends only what changed on a Send invoice draft", () => {
		expect(invoiceUpdatePatch(SEND, { ...SEND, daysUntilDue: "21" })).toEqual({
			state: "ready",
			input: { days_until_due: 21 },
		});
		expect(
			invoiceUpdatePatch(SEND, { ...SEND, description: "October" }),
		).toEqual({ state: "ready", input: { description: "October" } });
	});

	it("drops the days when switching to Charge automatically, even invalid ones", () => {
		expect(
			invoiceUpdatePatch(SEND, {
				...SEND,
				collectionMethod: "CHARGE_AUTOMATICALLY",
				daysUntilDue: "abc",
			}),
		).toEqual({
			state: "ready",
			input: { collection_method: "CHARGE_AUTOMATICALLY" },
		});
	});

	it("sends nothing when nothing changed", () => {
		// The update schema refuses an empty body.
		expect(
			invoiceUpdatePatch(SEND, { ...SEND, description: " September " }),
		).toEqual({ state: "unchanged" });
	});

	it("refuses changed days that are not a whole number", () => {
		expect(invoiceUpdatePatch(SEND, { ...SEND, daysUntilDue: "2.5" })).toEqual({
			state: "invalid",
			errors: { daysUntilDue: DAYS },
		});
	});
});

describe("line form", () => {
	it("fills the description and unit amount from a picked price", () => {
		expect(
			withPickedPrice(emptyLineForm(), {
				price: HARDWARE_PRICE,
				productName: "Hardware Reader",
			}),
		).toEqual({
			priceId: PRICE,
			description: "Hardware Reader",
			quantity: "1",
			unitAmount: "8500",
		});
	});

	it("keeps the typed values when the price is unlinked", () => {
		expect(withPickedPrice(lineFormFrom(HARDWARE_LINE), null)).toEqual({
			priceId: null,
			description: "Hardware Reader",
			quantity: "1",
			unitAmount: "8500",
		});
	});

	it("builds a free-text line without a price id", () => {
		expect(
			validateLineCreate({
				priceId: null,
				description: " Setup fee ",
				quantity: "1",
				unitAmount: "1,500.50",
			}),
		).toEqual({
			state: "ready",
			input: { description: "Setup fee", quantity: 1, unit_amount: 150_050 },
		});
	});

	it("sends the price id with a priced line", () => {
		expect(
			validateLineCreate(
				withPickedPrice(emptyLineForm(), {
					price: HARDWARE_PRICE,
					productName: "Hardware Reader",
				}),
			),
		).toEqual({
			state: "ready",
			input: {
				description: "Hardware Reader",
				quantity: 1,
				unit_amount: 850_000,
				price_id: PRICE,
			},
		});
	});

	it("puts each refusal on the box that causes it", () => {
		expect(
			validateLineCreate({
				priceId: null,
				description: "  ",
				quantity: "1.5",
				unitAmount: "12.345",
			}),
		).toEqual({
			state: "invalid",
			errors: {
				description: "Enter a description",
				quantity: "Enter a whole quantity, 1 or more",
				unitAmount: "Enter an amount with at most two decimals, like 1,500.50",
			},
		});
	});

	it("refuses a line whose amount would overflow its integer column", () => {
		// 3 × KES 10,000,000.00 is 3,000,000,000 minor units.
		expect(
			validateLineCreate({
				priceId: null,
				description: "Servers",
				quantity: "3",
				unitAmount: "10,000,000",
			}),
		).toMatchObject({
			state: "invalid",
			errors: { quantity: expect.any(String) },
		});
	});
});

describe("lineUpdatePatch", () => {
	const shown = lineFormFrom(HARDWARE_LINE);

	it("sends null to unlink the price, so the SDK re-taxes the line", () => {
		expect(lineUpdatePatch(shown, withPickedPrice(shown, null))).toEqual({
			state: "ready",
			input: { price_id: null },
		});
	});

	it("sends only the quantity when only the quantity changed", () => {
		expect(lineUpdatePatch(shown, { ...shown, quantity: "2" })).toEqual({
			state: "ready",
			input: { quantity: 2 },
		});
	});

	it("treats the same amount typed differently as unchanged", () => {
		expect(
			lineUpdatePatch(shown, { ...shown, unitAmount: "8,500.00" }),
		).toEqual({ state: "unchanged" });
	});
});
```

- [ ] **Step 3: Run both to verify they fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/invoice-actions.test.ts ui/tests/invoice-write-form.test.ts`
Expected: FAIL, `Failed to resolve import "../src/routes/invoices/actions"` and `"../src/routes/invoices/write-form"`.

- [ ] **Step 4: Export three price-form helpers** (`packages/studio/ui/src/routes/prices/price-form.ts`)

- `:218` `const majorText = (minor: number): string => {` → `export const majorText = (minor: number): string => {`
- `:246` `const INTEGER_MAX = 2_147_483_647;` → `export const INTEGER_MAX = 2_147_483_647;`
- `:248` `const AMOUNT_TOO_LARGE = \`Enter an amount up to ${new Intl.NumberFormat(` → `export const AMOUNT_TOO_LARGE = \`Enter an amount up to ${new Intl.NumberFormat(`

- [ ] **Step 5: Create `packages/studio/ui/src/routes/invoices/actions.ts`**

```ts
import type { InvoiceStatus } from "../../../../src/lanes/domain/contract";

export type InvoiceAction =
	"edit" | "add_line" | "finalize" | "void" | "mark_uncollectible";

/** An action the page offers, with why it can't be pressed yet if it can't. */
export type InvoiceActionOffer = {
	action: InvoiceAction;
	disabledReason: string | null;
};

/** Read after "Finalize — " in the button's accessible name and title. */
export const FINALIZE_NEEDS_LINES = "add a line first";

/**
 * The actions `packages/machines/src/invoice/invoice.machine.ts` allows from
 * `status`, in the order the page shows them. Pay is left out: it charges
 * the customer. Finalize stays on an empty draft, disabled with its reason,
 * because the SDK refuses to finalize an invoice with no lines.
 */
export const invoiceActionsFor = (
	status: InvoiceStatus,
	lineCount: number,
): InvoiceActionOffer[] => {
	switch (status) {
		case "DRAFT":
			return [
				{ action: "edit", disabledReason: null },
				{ action: "add_line", disabledReason: null },
				{
					action: "finalize",
					disabledReason: lineCount === 0 ? FINALIZE_NEEDS_LINES : null,
				},
				{ action: "void", disabledReason: null },
			];
		case "OPEN":
			return [
				{ action: "void", disabledReason: null },
				{ action: "mark_uncollectible", disabledReason: null },
			];
		case "PAID":
		case "VOID":
		case "UNCOLLECTIBLE":
			return [];
	}
};
```

- [ ] **Step 6: Create `packages/studio/ui/src/routes/invoices/write-form.ts`**

```ts
import type {
	InvoiceCollectionMethod,
	InvoiceCreateInputDraft,
	InvoiceFull,
	InvoiceLine,
	InvoiceLineCreateInputDraft,
	InvoiceLineUpdateInput,
	InvoiceUpdateInput,
	PriceSummary,
} from "../../../../src/lanes/domain/contract";
import {
	AMOUNT_TOO_LARGE,
	INTEGER_MAX,
	majorText,
	toMinorUnits,
} from "../prices/price-form";

export const COLLECTION_METHOD_LABELS: Record<InvoiceCollectionMethod, string> =
	{
		CHARGE_AUTOMATICALLY: "Charge automatically",
		SEND_INVOICE: "Send invoice",
	};

/** What the days box holds before the reader types, shown for Send invoice. */
const DEFAULT_DAYS_UNTIL_DUE = "30";

const CUSTOMER_REQUIRED = "Choose a customer";
const DAYS = "Enter a whole number of days, 1 or more";
const DESCRIPTION_REQUIRED = "Enter a description";
const QUANTITY = "Enter a whole quantity, 1 or more";
const AMOUNT_REQUIRED = "Enter an amount";
const AMOUNT_FORMAT =
	"Enter an amount with at most two decimals, like 1,500.50";
const LINE_TOO_LARGE =
	"Lower the quantity or the unit amount: a line can bill up to 21,474,836.47";

const WHOLE = /^\d+$/u;

/**
 * A count of 1 or more that fits the Postgres `integer` it lands in; `null`
 * for anything else. The number box lets `1.5` through so it earns this
 * message rather than quietly becoming `15`.
 */
const positiveWhole = (text: string): number | null => {
	const trimmed = text.trim();
	if (!WHOLE.test(trimmed)) return null;
	const count = Number(trimmed);
	return count >= 1 && count <= INTEGER_MAX ? count : null;
};

/** Both sides are built with the same key order, so this is a deep compare. */
const sameValues = (a: object, b: object): boolean =>
	JSON.stringify(a) === JSON.stringify(b);

export type InvoiceEditValues = {
	collectionMethod: InvoiceCollectionMethod;
	/** Kept while hidden so switching back restores it; sent only for Send invoice. */
	daysUntilDue: string;
	description: string;
};

export type InvoiceFormValues = InvoiceEditValues & {
	customerId: string | null;
};

export type InvoiceFormErrors = { customer?: string; daysUntilDue?: string };

export type InvoiceCreateVerdict =
	| { state: "invalid"; errors: InvoiceFormErrors }
	| { state: "ready"; input: InvoiceCreateInputDraft };

export type InvoiceUpdateVerdict =
	| { state: "unchanged" }
	| { state: "invalid"; errors: InvoiceFormErrors }
	| { state: "ready"; input: InvoiceUpdateInput };

export const emptyInvoiceForm = (): InvoiceFormValues => ({
	collectionMethod: "CHARGE_AUTOMATICALLY",
	daysUntilDue: DEFAULT_DAYS_UNTIL_DUE,
	description: "",
	customerId: null,
});

export const invoiceCreateDirty = (values: InvoiceFormValues): boolean =>
	!sameValues(values, emptyInvoiceForm());

/** A blank description is left out rather than sent as `""`. */
export const validateInvoiceCreate = (
	values: InvoiceFormValues,
): InvoiceCreateVerdict => {
	const errors: InvoiceFormErrors = {};
	const { customerId } = values;
	if (customerId === null) errors.customer = CUSTOMER_REQUIRED;
	const sendInvoice = values.collectionMethod === "SEND_INVOICE";
	const days = sendInvoice ? positiveWhole(values.daysUntilDue) : null;
	if (sendInvoice && days === null) errors.daysUntilDue = DAYS;
	if (customerId === null || errors.daysUntilDue !== undefined) {
		return { state: "invalid", errors };
	}
	const input: InvoiceCreateInputDraft = {
		customer_id: customerId,
		collection_method: values.collectionMethod,
	};
	if (days !== null) input.days_until_due = days;
	const description = values.description.trim();
	if (description !== "") input.description = description;
	return { state: "ready", input };
};

export const invoiceEditForm = (invoice: InvoiceFull): InvoiceEditValues => ({
	collectionMethod: invoice.collectionMethod,
	daysUntilDue:
		invoice.daysUntilDue === null
			? DEFAULT_DAYS_UNTIL_DUE
			: String(invoice.daysUntilDue),
	description: invoice.description ?? "",
});

/**
 * Only what changed. The SDK's update refuses `SEND_INVOICE` without
 * `days_until_due`, so a switch to Send invoice carries the days with it;
 * with Charge automatically the days box is hidden and never sent.
 */
export const invoiceUpdatePatch = (
	shown: InvoiceEditValues,
	values: InvoiceEditValues,
): InvoiceUpdateVerdict => {
	const input: InvoiceUpdateInput = {};
	const methodChanged = values.collectionMethod !== shown.collectionMethod;
	if (methodChanged) input.collection_method = values.collectionMethod;
	const daysChanged = values.daysUntilDue.trim() !== shown.daysUntilDue.trim();
	if (
		values.collectionMethod === "SEND_INVOICE" &&
		(methodChanged || daysChanged)
	) {
		const days = positiveWhole(values.daysUntilDue);
		if (days === null) {
			return { state: "invalid", errors: { daysUntilDue: DAYS } };
		}
		input.days_until_due = days;
	}
	const description = values.description.trim();
	if (description !== shown.description.trim()) {
		input.description = description;
	}
	return Object.keys(input).length === 0
		? { state: "unchanged" }
		: { state: "ready", input };
};

export const invoiceEditDirty = (
	shown: InvoiceEditValues,
	values: InvoiceEditValues,
): boolean => !sameValues(shown, values);

/** What choosing a line's price hands the sheet: the price and whose it is. */
export type PickedPrice = { price: PriceSummary; productName: string };

/** Amounts are major units as typed; counts are text until validated. */
export type LineFormValues = {
	priceId: string | null;
	description: string;
	quantity: string;
	unitAmount: string;
};

export type LineFormErrors = {
	description?: string;
	quantity?: string;
	unitAmount?: string;
};

export type LineCreateVerdict =
	| { state: "invalid"; errors: LineFormErrors }
	| { state: "ready"; input: InvoiceLineCreateInputDraft };

export type LineUpdateVerdict =
	| { state: "unchanged" }
	| { state: "invalid"; errors: LineFormErrors }
	| { state: "ready"; input: InvoiceLineUpdateInput };

export const emptyLineForm = (): LineFormValues => ({
	priceId: null,
	description: "",
	quantity: "1",
	unitAmount: "",
});

export const lineFormFrom = (line: InvoiceLine): LineFormValues => ({
	priceId: line.priceId,
	description: line.description,
	quantity: String(line.quantity),
	unitAmount: majorText(line.unitAmount),
});

/**
 * A picked price names the line after its product and bills the price's
 * unit amount; both boxes stay editable. Unlinking keeps what they hold.
 */
export const withPickedPrice = (
	values: LineFormValues,
	pick: PickedPrice | null,
): LineFormValues => {
	if (pick === null) return { ...values, priceId: null };
	const { price, productName } = pick;
	return {
		...values,
		priceId: price.id,
		description: productName,
		unitAmount:
			price.unitAmount === null
				? values.unitAmount
				: majorText(price.unitAmount),
	};
};

export const lineFormDirty = (
	shown: LineFormValues,
	values: LineFormValues,
): boolean => !sameValues(shown, values);

type ParsedAmount =
	{ ok: true; value: number } | { ok: false; message: string };

const unitAmountFrom = (text: string): ParsedAmount => {
	const trimmed = text.trim();
	if (trimmed === "") return { ok: false, message: AMOUNT_REQUIRED };
	const minor = toMinorUnits(trimmed);
	if (minor === null) return { ok: false, message: AMOUNT_FORMAT };
	if (minor > INTEGER_MAX) return { ok: false, message: AMOUNT_TOO_LARGE };
	return { ok: true, value: minor };
};

type ParsedLine =
	| { state: "invalid"; errors: LineFormErrors }
	| { state: "ok"; description: string; quantity: number; unitAmount: number };

const parseLine = (values: LineFormValues): ParsedLine => {
	const errors: LineFormErrors = {};
	const description = values.description.trim();
	if (description === "") errors.description = DESCRIPTION_REQUIRED;
	const quantity = positiveWhole(values.quantity);
	if (quantity === null) errors.quantity = QUANTITY;
	const unit = unitAmountFrom(values.unitAmount);
	if (!unit.ok) errors.unitAmount = unit.message;
	if (description === "" || quantity === null || !unit.ok) {
		return { state: "invalid", errors };
	}
	// The SDK stores quantity × unit amount in an `integer` column too.
	if (quantity * unit.value > INTEGER_MAX) {
		return { state: "invalid", errors: { quantity: LINE_TOO_LARGE } };
	}
	return { state: "ok", description, quantity, unitAmount: unit.value };
};

export const validateLineCreate = (
	values: LineFormValues,
): LineCreateVerdict => {
	const parsed = parseLine(values);
	if (parsed.state === "invalid") return parsed;
	const input: InvoiceLineCreateInputDraft = {
		description: parsed.description,
		quantity: parsed.quantity,
		unit_amount: parsed.unitAmount,
	};
	if (values.priceId !== null) input.price_id = values.priceId;
	return { state: "ready", input };
};

/** Numbers compare as numbers, so `8,500.00` over `8500` is no change. */
export const lineUpdatePatch = (
	shown: LineFormValues,
	values: LineFormValues,
): LineUpdateVerdict => {
	const parsed = parseLine(values);
	if (parsed.state === "invalid") return parsed;
	const input: InvoiceLineUpdateInput = {};
	if (parsed.description !== shown.description.trim()) {
		input.description = parsed.description;
	}
	if (parsed.quantity !== positiveWhole(shown.quantity)) {
		input.quantity = parsed.quantity;
	}
	if (parsed.unitAmount !== toMinorUnits(shown.unitAmount)) {
		input.unit_amount = parsed.unitAmount;
	}
	// `null` unlinks the price; the SDK then re-taxes the line at 0.
	if (values.priceId !== shown.priceId) input.price_id = values.priceId;
	return Object.keys(input).length === 0
		? { state: "unchanged" }
		: { state: "ready", input };
};
```

- [ ] **Step 7: Run both to verify they pass**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/invoice-actions.test.ts ui/tests/invoice-write-form.test.ts ui/tests/price-form.test.ts`
Expected: PASS (`price-form.test.ts` rides along because its module gained exports).

- [ ] **Step 8: Types and lint.** `bunx tsc -p packages/studio/ui/tsconfig.json --noEmit` → exit 0. `bunx oxlint packages/studio` → exit 0.

- [ ] **Step 9: Commit**

```bash
bunx oxfmt packages/studio/ui/src/routes/invoices/actions.ts packages/studio/ui/src/routes/invoices/write-form.ts packages/studio/ui/src/routes/prices/price-form.ts packages/studio/ui/tests/invoice-actions.test.ts packages/studio/ui/tests/invoice-write-form.test.ts
git add packages/studio/ui/src/routes/invoices/actions.ts packages/studio/ui/src/routes/invoices/write-form.ts packages/studio/ui/src/routes/prices/price-form.ts packages/studio/ui/tests/invoice-actions.test.ts packages/studio/ui/tests/invoice-write-form.test.ts
git commit -m "feat(studio): invoice actions and form logic" -m "The actions an invoice offers follow its state machine. The sheets build payloads the SDK accepts: it refuses Send invoice without days_until_due and stores each line amount in an integer column."
```

---

### Task D3: Invoice list and detail pages, router, nav and customer links

The read half: both pages, reachable from the nav and from a customer's invoices card. No write control appears in this task; D4 adds them.

**Files:**

- Modify: `packages/studio/ui/src/components/catalog-pickers.tsx:17` (type import), `:336` (new `customerOption` above `CustomerPicker`), `:353-363` (`CustomerPicker` options), `:373` (append `CustomerSelect`)
- Create: `packages/studio/ui/src/routes/invoices/detail.tsx`, `packages/studio/ui/src/routes/invoices/list.tsx`
- Modify: `packages/studio/ui/src/router.tsx:15` (imports), `:165` (routes), `:277` (tree)
- Modify: `packages/studio/ui/src/shell/nav.ts:136`
- Modify: `packages/studio/ui/src/routes/customers/detail.tsx:67-97` (`RelatedTarget`, `relatedTarget`), `:150-160` (`RowLink` switch)
- Modify: `packages/studio/ui/src/routes/customers/errors.tsx:11` (import), `:102` (new case after `unknown_discount`)
- Modify: `packages/studio/ui/src/routes/domain.css:1632` (append one rule)
- Test: `packages/studio/ui/tests/router-phase3.test.ts:118` (append), `packages/studio/ui/tests/customer-detail-phase3.test.ts:17-31`

**Interfaces:**

- Consumes: D1's `useInvoiceList`, `useInvoice`, `invoiceQueryFromSearch`, `initialInvoicesSearch`, `invoicesSearchSchema`, `PAGE_SIZES`, `InvoicesSearch`; D2's `COLLECTION_METHOD_LABELS`; existing `DomainErrorPanel`, `IdChip`, `useBackToList`, `useDomainClient`, `useSearchTerm`, `cursorPager`, `firstPage`, `formatMoney`, `formatDate`, `formatDateTime`, `orDash`, `shortId`, `statusTone`, `customerName`.
- Produces: `CustomerSelect({ name, label, placeholder, value: string | null, invalid, disabled, className?, onValueChange: (id: string | null) => void })`; in `detail.tsx`: `INVOICE_STATUSES: Record<InvoiceStatus, { label: string; tone: StatusTone }>`, `InvoiceStatusBadge({ status })`, the internal `TotalsFooter({ invoice, actions: boolean })` and `LineDescription({ line })` that D4 reuses, `InvoiceDetailPage`; in `list.tsx`: `InvoicesListPage`; routes `/invoices/` and `/invoices/$id`.

- [ ] **Step 1: Write the failing router tests**

Append to `packages/studio/ui/tests/router-phase3.test.ts`:

```ts
describe("phase 5 invoices wiring", () => {
	it("makes the Invoices item a live link", () => {
		const invoices = itemById("invoices");
		expect(invoices.to).toBe("/invoices");
		expect(invoices.phase).toBeUndefined();
		expect(routableNavItems()).toContain(invoices);
	});

	it("lights the Invoices row while an invoice is open", () => {
		expect(activeNavTo("/invoices")).toBe("/invoices");
		expect(activeNavTo("/invoices/in_40060000")).toBe("/invoices");
	});

	it("sends a customer's related invoice to its own page", () => {
		expect(relatedTarget("invoices", "in_1")).toEqual({
			kind: "route",
			to: "/invoices/$id",
		});
	});
});
```

`packages/studio/ui/tests/customer-detail-phase3.test.ts:26-30` asserts invoices open the explorer, which this task makes wrong. Replace `:17-31` with:

```ts
it("keeps the screenless tables pointed at the database explorer", () => {
	// Subscriptions have no page of their own, so their ids deep-link into
	// the explorer on the physical uuid — the SDK prefix stripped off.
	expect(relatedTarget("subscriptions", "sub_9-x")).toEqual({
		kind: "explorer",
		table: "subscriptions",
		rowId: "9-x",
	});
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/router-phase3.test.ts ui/tests/customer-detail-phase3.test.ts`
Expected: FAIL on `makes the Invoices item a live link` (`expected undefined to be '/invoices'`) and `sends a customer's related invoice to its own page` (received `kind: 'explorer'`).

- [ ] **Step 3: Nav item** (`packages/studio/ui/src/shell/nav.ts:136`)

Replace `{ id: "invoices", label: "Invoices", icon: FileTextIcon, phase: 5 },` with:

```ts
			{
				id: "invoices",
				label: "Invoices",
				icon: FileTextIcon,
				to: "/invoices",
			},
```

- [ ] **Step 4: Customer links** (`packages/studio/ui/src/routes/customers/detail.tsx`)

Replace `:67-97` with:

```tsx
/**
 * Where a related record's id points: records with their own screen navigate
 * to it; subscriptions deep-link into the database explorer, filtered to the
 * one physical row.
 */
export type RelatedTarget =
	| {
			kind: "route";
			to:
				| "/products/$id"
				| "/prices/$id"
				| "/payment-intents/$id"
				| "/transactions/$id"
				| "/invoices/$id";
	  }
	| { kind: "explorer"; table: string; rowId: string };

export const relatedTarget = (table: string, id: string): RelatedTarget => {
	if (table === "products") {
		return { kind: "route", to: "/products/$id" };
	}
	if (table === "prices") {
		return { kind: "route", to: "/prices/$id" };
	}
	if (table === "payment_intents") {
		return { kind: "route", to: "/payment-intents/$id" };
	}
	if (table === "transactions") {
		return { kind: "route", to: "/transactions/$id" };
	}
	if (table === "invoices") {
		return { kind: "route", to: "/invoices/$id" };
	}
	return { kind: "explorer", table, rowId: physicalId(id) };
};
```

In `RowLink`'s `switch (target.to)`, after the `"/payment-intents/$id"` case (`:150-160`), add:

```tsx
			case "/invoices/$id":
				return (
					<Link
						to="/invoices/$id"
						params={{ id }}
						className="domain-row-link"
						title={`Open ${id}`}
					>
						{label}
					</Link>
				);
```

The invoices card (`:580-623`) already renders `<RowLink table="invoices" id={invoice.id} />`, so its rows now open the invoice page with no further change. (This does not type-check until Step 9 registers the route; run tsc only at Step 11.)

- [ ] **Step 5: Run the router tests to verify they pass**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/router-phase3.test.ts ui/tests/customer-detail-phase3.test.ts ui/tests/nav-title.test.ts`
Expected: PASS.

- [ ] **Step 6: `CustomerSelect`** (`packages/studio/ui/src/components/catalog-pickers.tsx`)

Change `:17` to:

```ts
import type {
	CustomerSummary,
	PriceSummary,
} from "../../../src/lanes/domain/contract";
```

Insert above `CustomerPicker` (`:336`):

```tsx
/** A customer as a search option: the name, and the address that says whose. */
const customerOption = (customer: CustomerSummary): PickerOption => {
	const label = customerName(customer);
	const contact = customer.email ?? customer.phoneNumber;
	return {
		id: customer.id,
		label,
		// The address says who a name belongs to; it is not repeated when it
		// is already the whole label.
		hint: contact === null || contact === label ? null : contact,
	};
};
```

In `CustomerPicker`, replace the `options:` mapping (`:353-363`) with:

```tsx
				options: results.data?.data.map(customerOption),
```

Insert after `CustomerPicker` (`:373`):

```tsx
/**
 * One customer, searched by name, email or phone: the invoice sheet's
 * customer and the invoices list's filter. A pick keeps its name after the
 * search moves on; an id that arrived in the URL shows as the id until the
 * reader picks again.
 */
export const CustomerSelect = ({
	name,
	label,
	placeholder,
	value,
	invalid,
	disabled,
	className,
	onValueChange,
}: {
	name: string;
	/** The box's accessible name; a sheet also shows it as the field label. */
	label: string;
	placeholder: string;
	value: string | null;
	invalid: boolean;
	disabled: boolean;
	className?: string;
	onValueChange: (id: string | null) => void;
}): ReactElement => {
	const client = useDomainClient();
	const [applied, setApplied] = useState("");
	const search = useSearchTerm(applied, setApplied);
	const settled = applied.trim();
	const [open, setOpen] = useState(false);
	const [labels, setLabels] = useState<Labels>({});
	const results = useCustomerList(client, {
		limit: PICKER_LIMIT,
		search: settled === "" ? undefined : settled,
	});
	const options = results.data?.data.map(customerOption) ?? [];
	const byId = new Map(options.map((option) => [option.id, option]));
	const searchSettled = !results.isFetching && results.data !== undefined;

	return (
		<div
			className={
				className === undefined
					? "catalog-picker"
					: `catalog-picker ${className}`
			}
		>
			{results.error === null ? null : (
				<LoadFailed
					message={CUSTOMER_WORDING.failed}
					onRetry={() => {
						void results.refetch();
					}}
				/>
			)}
			<Combobox
				items={options.map((option) => option.id)}
				value={value}
				disabled={disabled}
				filter={null}
				itemToStringLabel={(id: unknown) =>
					byId.get(String(id))?.label ?? labels[String(id)] ?? String(id)
				}
				onOpenChange={(next: boolean) => setOpen(next)}
				onInputValueChange={(next: string) => search.change(next)}
				onValueChange={(next: unknown) => {
					const id = typeof next === "string" ? next : null;
					const option = id === null ? undefined : byId.get(id);
					if (id !== null && option !== undefined) {
						setLabels((known) => ({ ...known, [id]: option.label }));
					}
					onValueChange(id);
				}}
			>
				<ComboboxInput
					name={name}
					aria-label={label}
					aria-invalid={invalid || undefined}
					placeholder={placeholder}
					autoComplete="off"
					spellCheck={false}
					maxLength={SEARCH_MAX_LENGTH}
					onKeyDown={(event) => {
						if (event.key === "Enter") search.submit();
					}}
				/>
				<ComboboxContent aria-busy={results.isFetching}>
					<ComboboxEmpty>
						{results.isFetching
							? CUSTOMER_WORDING.searching
							: CUSTOMER_WORDING.none(settled)}
					</ComboboxEmpty>
					<ComboboxList>
						{(id: string) => {
							const option = byId.get(id);
							return (
								<ComboboxItem key={id} value={id}>
									<span className="price-sheet__option">
										<span>{option?.label ?? id}</span>
										{option === undefined || option.hint === null ? null : (
											<span className="price-sheet__option-hint">
												{option.hint}
											</span>
										)}
									</span>
								</ComboboxItem>
							);
						}}
					</ComboboxList>
				</ComboboxContent>
			</Combobox>
			<Announcer
				text={
					open && searchSettled
						? options.length === 0
							? CUSTOMER_WORDING.none(settled)
							: CUSTOMER_WORDING.found(
									options.length,
									results.data?.hasMore ?? false,
								)
						: ""
				}
			/>
		</div>
	);
};
```

- [ ] **Step 7: Create `packages/studio/ui/src/routes/invoices/detail.tsx`**

Structure mirrors `routes/discounts/detail.tsx` (heading, cards, timeline) and `routes/customers/detail.tsx` (related tables).

```tsx
import { Badge } from "@senly/ui/badge";
import { Card } from "@senly/ui/card";
import { Skeleton } from "@senly/ui/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableFooter,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/table";
import { getRouteApi, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import type {
	EventSummary,
	InvoiceFull,
	InvoiceLine,
	InvoiceStatus,
	PaymentIntentSummary,
} from "../../../../src/lanes/domain/contract";
import {
	formatDate,
	formatDateTime,
	formatMoney,
	orDash,
	shortId,
	statusTone,
} from "../../lib/domain-format";
import type { StatusTone } from "../../lib/domain-format";
import { useInvoice } from "../../lib/queries";
import { useBackToList } from "../customers/back-to-list";
import { useDomainClient } from "../customers/client";
import { IdChip } from "../customers/copy";
import { DomainErrorPanel } from "../customers/errors";

import "../domain.css";
import { initialInvoicesSearch } from "./search";
import { COLLECTION_METHOD_LABELS } from "./write-form";

const route = getRouteApi("/invoices/$id");

const COUNT = new Intl.NumberFormat();

/**
 * The status the SDK stores, never a claim that money moved: Paid is set
 * only after the provider confirms. Uncollectible is the one failure; Void
 * is a decision, so it stays quiet. The badge always carries the word.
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

export const InvoiceStatusBadge = ({
	status,
}: {
	status: InvoiceStatus;
}): ReactElement => (
	<Badge
		variant="secondary"
		className="domain-status"
		data-tone={INVOICE_STATUSES[status].tone}
	>
		{INVOICE_STATUSES[status].label}
	</Badge>
);

/** A labelled value in a card. */
const Field = ({
	label,
	children,
}: {
	label: string;
	children: ReactNode;
}): ReactElement => (
	<div className="domain-field">
		<span className="domain-field__label">{label}</span>
		<span className="domain-field__value">{children}</span>
	</div>
);

/** A lifecycle timestamp, shown only once the invoice reached it. */
const StampField = ({
	label,
	at,
}: {
	label: string;
	at: string | null;
}): ReactElement | null =>
	at === null ? null : (
		<Field label={label}>
			<span title={at}>{formatDateTime(at)}</span>
		</Field>
	);

const periodLabel = (start: string | null, end: string | null): string =>
	start === null && end === null
		? "—"
		: `${formatDate(start)}–${formatDate(end)}`;

const InvoiceFields = ({ invoice }: { invoice: InvoiceFull }): ReactElement => (
	<div className="domain-fields">
		<Field label="Customer">
			<Link
				className="domain-field__link"
				to="/customers/$id"
				params={{ id: invoice.customerId }}
				title={invoice.customerId}
			>
				{invoice.customerName ?? invoice.customerId}
			</Link>
		</Field>
		<Field label="Collection method">
			{COLLECTION_METHOD_LABELS[invoice.collectionMethod]}
		</Field>
		<Field label="Due date">
			{invoice.dueDate === null ? (
				"—"
			) : (
				<span title={invoice.dueDate}>{formatDate(invoice.dueDate)}</span>
			)}
		</Field>
		{invoice.daysUntilDue === null ? null : (
			<Field label="Days until due">{COUNT.format(invoice.daysUntilDue)}</Field>
		)}
		<Field label="Period">
			{periodLabel(invoice.periodStart, invoice.periodEnd)}
		</Field>
		<Field label="Subscription">
			{invoice.subscriptionId === null ? (
				"—"
			) : (
				<span translate="no">{invoice.subscriptionId}</span>
			)}
		</Field>
		<Field label="Description">{orDash(invoice.description)}</Field>
		<StampField label="Finalized" at={invoice.finalizedAt} />
		<StampField label="Paid" at={invoice.paidAt} />
		<StampField label="Voided" at={invoice.voidedAt} />
		<StampField
			label="Marked uncollectible"
			at={invoice.markedUncollectibleAt}
		/>
	</div>
);

/** The description leads; a priced line's price links beneath it. */
const LineDescription = ({ line }: { line: InvoiceLine }): ReactElement => (
	<div className="domain-cell__stack">
		<span className="domain-cell__lead" title={line.description}>
			{line.description}
		</span>
		{line.priceId === null ? null : (
			<Link
				to="/prices/$id"
				params={{ id: line.priceId }}
				className="domain-row-link"
				title={`Open ${line.priceId}`}
			>
				<span className="domain-row-link__id" translate="no">
					{shortId(line.priceId)}
				</span>
			</Link>
		)}
	</div>
);

/**
 * The invoice's totals as the SDK stored them, under the Amount column.
 * `actions` adds the trailing cell a draft's row-actions column needs.
 */
const TotalsFooter = ({
	invoice,
	actions,
}: {
	invoice: InvoiceFull;
	actions: boolean;
}): ReactElement => {
	const rows = [
		{ label: "Subtotal", minor: invoice.subtotal },
		{ label: "VAT", minor: invoice.tax },
		// `-0` would print as "-KES 0.00".
		{
			label: "Discount",
			minor: invoice.discount === 0 ? 0 : -invoice.discount,
		},
		{ label: "Total", minor: invoice.total },
		{ label: "Amount paid", minor: invoice.amountPaid },
		{ label: "Amount due", minor: invoice.amountDue },
	];
	return (
		<TableFooter>
			{rows.map((row) => (
				<TableRow key={row.label}>
					<TableCell colSpan={4} className="domain-cell--amount">
						{row.label}
					</TableCell>
					<TableCell className="domain-cell--amount">
						{formatMoney(row.minor, invoice.currency)}
					</TableCell>
					{actions ? <TableCell /> : null}
				</TableRow>
			))}
		</TableFooter>
	);
};

const LinesCard = ({
	invoice,
	lines,
}: {
	invoice: InvoiceFull;
	lines: InvoiceLine[];
}): ReactElement => {
	const money = (minor: number): string => formatMoney(minor, invoice.currency);
	return (
		<Card className="domain-card">
			<h2 className="domain-card__title">
				Lines
				<Badge variant="secondary">{lines.length}</Badge>
			</h2>
			{lines.length === 0 ? (
				<p className="domain-panel__empty">
					{invoice.status === "DRAFT"
						? "No lines yet. A draft needs at least one line before it can be finalized."
						: "This invoice has no lines."}
				</p>
			) : (
				<Table className="domain-related-table">
					<TableHeader>
						<TableRow>
							<TableHead>Description</TableHead>
							<TableHead className="domain-cell--amount">Quantity</TableHead>
							<TableHead className="domain-cell--amount">Unit amount</TableHead>
							<TableHead className="domain-cell--amount">VAT</TableHead>
							<TableHead className="domain-cell--amount">Amount</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{lines.map((line) => (
							<TableRow key={line.id}>
								<TableCell>
									<LineDescription line={line} />
								</TableCell>
								<TableCell className="domain-cell--amount">
									{COUNT.format(line.quantity)}
								</TableCell>
								<TableCell className="domain-cell--amount">
									{money(line.unitAmount)}
								</TableCell>
								<TableCell className="domain-cell--amount">
									{money(line.taxAmount)}
								</TableCell>
								<TableCell className="domain-cell--amount">
									{money(line.amount)}
								</TableCell>
							</TableRow>
						))}
					</TableBody>
					<TotalsFooter invoice={invoice} actions={false} />
				</Table>
			)}
		</Card>
	);
};

const PaymentIntentsCard = ({
	intents,
}: {
	intents: PaymentIntentSummary[];
}): ReactElement => (
	<Card className="domain-card">
		<h2 className="domain-card__title">
			Payment intents
			<Badge variant="secondary">{intents.length}</Badge>
		</h2>
		{intents.length === 0 ? (
			<p className="domain-panel__empty">
				No payment intents for this invoice yet.
			</p>
		) : (
			<Table className="domain-related-table">
				<TableHeader>
					<TableRow>
						<TableHead>Payment intent</TableHead>
						<TableHead>Status</TableHead>
						<TableHead className="domain-cell--amount">Amount</TableHead>
						<TableHead>Created</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{intents.map((intent) => (
						<TableRow key={intent.id}>
							<TableCell>
								<Link
									to="/payment-intents/$id"
									params={{ id: intent.id }}
									className="domain-row-link"
									title={`Open ${intent.id}`}
								>
									<span className="domain-row-link__id" translate="no">
										{shortId(intent.id)}
									</span>
								</Link>
							</TableCell>
							<TableCell>
								<Badge
									variant="secondary"
									className="domain-status"
									data-tone={statusTone(intent.status)}
								>
									{intent.status}
								</Badge>
							</TableCell>
							<TableCell className="domain-cell--amount">
								{formatMoney(intent.amount, intent.currency)}
							</TableCell>
							<TableCell title={intent.createdAt}>
								{formatDate(intent.createdAt)}
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		)}
	</Card>
);

const TimelineCard = ({ events }: { events: EventSummary[] }): ReactElement => (
	<Card className="domain-card">
		<h2 className="domain-card__title">
			Timeline
			<Badge variant="secondary">{events.length}</Badge>
		</h2>
		{events.length === 0 ? (
			<p className="domain-panel__empty">
				No events reference this invoice yet.
			</p>
		) : (
			<Table className="domain-related-table">
				<TableHeader>
					<TableRow>
						<TableHead>Event</TableHead>
						<TableHead>Type</TableHead>
						<TableHead className="domain-cell--amount">Attempts</TableHead>
						<TableHead>Created</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{events.map((event) => (
						<TableRow key={event.id}>
							<TableCell>
								<Link
									to="/events/$id"
									params={{ id: event.id }}
									className="domain-row-link"
									title={`Open ${event.id}`}
								>
									<span className="domain-row-link__id" translate="no">
										{shortId(event.id)}
									</span>
								</Link>
							</TableCell>
							<TableCell className="domain-cell--muted">{event.type}</TableCell>
							<TableCell
								className="domain-cell--amount"
								title={`Attempts: ${event.successfulDeliveries} succeeded, ${event.failedDeliveries} failed`}
							>
								{event.successfulDeliveries} / {event.failedDeliveries}
							</TableCell>
							<TableCell title={event.createdAt}>
								{formatDateTime(event.createdAt)}
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		)}
	</Card>
);

export const InvoiceDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const detail = useInvoice(client, id);
	const backToList = useBackToList();

	const back = (
		<Link
			to="/invoices"
			search={initialInvoicesSearch}
			className="domain-detail__back"
			onClick={backToList}
		>
			<ArrowLeft size={14} aria-hidden="true" />
			Invoices
		</Link>
	);

	if (detail.error !== null) {
		return (
			<div className="domain-detail">
				{back}
				<DomainErrorPanel
					error={detail.error}
					onRetry={() => {
						void detail.refetch();
					}}
				/>
			</div>
		);
	}

	if (detail.data === undefined) {
		return (
			<div className="domain-detail" aria-busy="true">
				{back}
				<div className="domain-detail__heading">
					<Skeleton className="domain-line domain-line--title" />
					<Skeleton className="domain-line domain-line--id" />
				</div>
				<Skeleton className="domain-detail__skeleton" />
			</div>
		);
	}

	const { invoice, lines, paymentIntents, timeline } = detail.data;

	return (
		<div className="domain-detail">
			{back}

			<div className="domain-detail__heading">
				<div className="domain-detail__head">
					<h1 className="domain-detail__title" translate="no">
						{invoice.number}
					</h1>
				</div>
				<div className="domain-detail__meta">
					<InvoiceStatusBadge status={invoice.status} />
					<IdChip id={invoice.id} label="Copy invoice id" />
					<span
						className="domain-detail__stamp"
						title={invoice.createdAt}
					>{`Created ${formatDate(invoice.createdAt)}`}</span>
				</div>
			</div>

			<Card className="domain-card">
				<h2 className="domain-card__title">Invoice</h2>
				<InvoiceFields invoice={invoice} />
			</Card>

			<LinesCard invoice={invoice} lines={lines} />
			<PaymentIntentsCard intents={paymentIntents} />
			<TimelineCard events={timeline} />
		</div>
	);
};
```

- [ ] **Step 8: Create `packages/studio/ui/src/routes/invoices/list.tsx`**

Mirrors `routes/discounts/list.tsx` (toolbar, debounced search through `useSearchTerm`, cursor pager, row link) with the payment-intents list's `customer` filter.

```tsx
import { Button } from "@senly/ui/button";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@senly/ui/input-group";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { Skeleton } from "@senly/ui/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/table";
import { getRouteApi, Link } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, RefreshCw, Search, X } from "lucide-react";
import { useMemo, useRef } from "react";
import type { ReactElement } from "react";

import { invoiceStatusSchema } from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { cursorPager, firstPage } from "../../lib/cursor-pager";
import { formatDate, formatMoney, shortId } from "../../lib/domain-format";
import { useInvoiceList } from "../../lib/queries";
import { useSearchTerm } from "../../lib/search-term";
import { useDomainClient } from "../customers/client";

import "../domain.css";
import { DomainErrorPanel } from "../customers/errors";
import { INVOICE_STATUSES, InvoiceStatusBadge } from "./detail";
import { invoiceQueryFromSearch, PAGE_SIZES } from "./search";
import type { InvoicesSearch } from "./search";

const route = getRouteApi("/invoices/");

/** Skeleton rows while the first page is in flight, capped to a screenful. */
const SKELETON_ROWS = 8;

const COUNT = new Intl.NumberFormat();

const HEADERS = [
	{ label: "Number", amount: false },
	{ label: "Customer", amount: false },
	{ label: "Status", amount: false },
	{ label: "Total", amount: true },
	{ label: "Amount due", amount: true },
	{ label: "Due date", amount: false },
	{ label: "Created", amount: false },
] as const;

/** "all" sends no filter; every other key is a status the lane filters on. */
const STATUS_ITEMS: Record<string, string> = {
	all: "All statuses",
	...Object.fromEntries(
		invoiceStatusSchema.options.map((status) => [
			status,
			INVOICE_STATUSES[status].label,
		]),
	),
};

/** The lane's cap on a number; a longer term is an invalid query. */
const NUMBER_MAX_LENGTH = 20;

export const InvoicesListPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDomainClient();

	const query = useMemo(() => invoiceQueryFromSearch(search), [search]);
	const list = useInvoiceList(client, query);

	const setSearch = (patch: Partial<InvoicesSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	// As on the discounts list: the URL takes the settled number untrimmed,
	// and a new number lands on the first page.
	const box = useSearchTerm(search.number, (term) =>
		setSearch({ number: term, ...firstPage }),
	);
	const searchInput = useRef<HTMLInputElement>(null);

	// The number the rows on screen were fetched with; the box runs ahead of
	// it while the reader types, and the empty state names what the lane
	// answered.
	const committed = search.number.trim();

	const clearFilters = (): void => {
		box.clear();
		setSearch({ status: undefined, customer: undefined });
	};

	const rows = list.data?.data ?? [];
	const pager = cursorPager(search, search.limit, list.data);
	const filtered =
		search.status !== undefined ||
		search.customer !== undefined ||
		committed !== "";
	const status =
		search.status === undefined
			? null
			: INVOICE_STATUSES[search.status].label.toLowerCase();
	// Full sentences per case rather than fragments glued together.
	const emptyTitle =
		committed !== ""
			? `No invoice has the number "${committed}"`
			: search.customer !== undefined
				? status === null
					? "This customer has no invoices"
					: `This customer has no ${status} invoices`
				: status === null
					? "No invoices yet"
					: `No ${status} invoices`;
	const emptyBody =
		committed !== ""
			? "The search matches a whole invoice number, like INV-1001."
			: filtered
				? "Clear the filters to see every invoice."
				: "Invoices appear here as soon as your app, a subscription or Studio creates them.";

	const openInvoice = (id: string): void => {
		// Return to this exact filtered page from the detail.
		void navigate({
			to: "/invoices/$id",
			params: { id },
			state: { from: "list" },
		});
	};

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<h1 className="domain-list__title">Invoices</h1>

				<div className="domain-list__tools">
					<Select
						items={STATUS_ITEMS}
						value={search.status ?? "all"}
						onValueChange={(next: unknown) => {
							const parsed = invoiceStatusSchema.safeParse(next);
							setSearch({
								status: parsed.success ? parsed.data : undefined,
								...firstPage,
							});
						}}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label="Filter by status"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="all">All statuses</SelectItem>
							{invoiceStatusSchema.options.map((option) => (
								<SelectItem key={option} value={option}>
									{INVOICE_STATUSES[option].label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<CustomerSelect
						name="customer"
						label="Filter by customer"
						placeholder="Filter by customer"
						className="invoice-customer-filter"
						value={search.customer ?? null}
						invalid={false}
						disabled={false}
						onValueChange={(customer) =>
							setSearch({ customer: customer ?? undefined, ...firstPage })
						}
					/>
					{search.customer === undefined ? null : (
						<Button
							variant="ghost"
							size="icon"
							aria-label="Clear customer filter"
							onClick={() => setSearch({ customer: undefined, ...firstPage })}
						>
							<X size={14} aria-hidden="true" />
						</Button>
					)}
					<InputGroup className="domain-search">
						<InputGroupInput
							ref={searchInput}
							value={box.term}
							placeholder="Search by number"
							aria-label="Search invoices by number"
							autoComplete="off"
							spellCheck={false}
							translate="no"
							maxLength={NUMBER_MAX_LENGTH}
							onChange={(event) => box.change(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === "Enter") box.submit();
							}}
						/>
						<InputGroupAddon>
							<Search aria-hidden="true" />
						</InputGroupAddon>
						{box.term === "" ? null : (
							<InputGroupAddon align="inline-end">
								<InputGroupButton
									size="icon-xs"
									aria-label="Clear search"
									onClick={() => {
										box.clear();
										// The button leaves with the term; the reader keeps typing.
										searchInput.current?.focus();
									}}
								>
									<X aria-hidden="true" />
								</InputGroupButton>
							</InputGroupAddon>
						)}
					</InputGroup>
					<Button
						variant="ghost"
						size="icon"
						className="domain-list__refresh"
						aria-label="Refresh"
						data-busy={list.isFetching}
						onClick={() => {
							void list.refetch();
						}}
					>
						<RefreshCw size={14} aria-hidden="true" />
					</Button>
				</div>
			</div>

			{list.error !== null ? (
				<DomainErrorPanel
					error={list.error}
					onRetry={() => {
						void list.refetch();
					}}
				>
					{filtered ? (
						<Button variant="outline" size="sm" onClick={clearFilters}>
							Clear filters
						</Button>
					) : null}
				</DomainErrorPanel>
			) : (
				<>
					<div
						className="domain-rows"
						data-busy={list.isFetching}
						aria-busy={list.isFetching}
					>
						<Table className="domain-rows__table">
							<TableHeader>
								<TableRow>
									{HEADERS.map((header) => (
										<TableHead
											key={header.label}
											className={
												header.amount ? "domain-cell--amount" : undefined
											}
										>
											{header.label}
										</TableHead>
									))}
								</TableRow>
							</TableHeader>
							<TableBody>
								{list.isPending ? (
									Array.from({ length: SKELETON_ROWS }, (_, row) => (
										<TableRow key={row} className="domain-rows__row" aria-busy>
											{HEADERS.map((header) => (
												<TableCell key={header.label}>
													<Skeleton className="domain-line domain-line--external" />
												</TableCell>
											))}
										</TableRow>
									))
								) : rows.length === 0 ? (
									<TableRow className="domain-rows__row domain-rows__row--empty">
										<TableCell colSpan={HEADERS.length}>
											<div className="domain-empty">
												<p className="domain-empty__title">{emptyTitle}</p>
												<p className="domain-empty__body">{emptyBody}</p>
												{filtered ? (
													<Button
														variant="outline"
														size="sm"
														onClick={clearFilters}
													>
														Clear filters
													</Button>
												) : null}
											</div>
										</TableCell>
									</TableRow>
								) : (
									rows.map((invoice) => (
										<TableRow
											key={invoice.id}
											className="domain-rows__row domain-rows__row--link"
											// The whole row opens the invoice for the pointer; the
											// number is the real link, so Tab, Enter and Cmd/Ctrl- or
											// middle-click all behave as they do on any link.
											onClick={(event) => {
												if (
													event.target instanceof Element &&
													event.target.closest("a") !== null
												)
													return;
												openInvoice(invoice.id);
											}}
										>
											<TableCell className="domain-rows__name">
												<Link
													to="/invoices/$id"
													params={{ id: invoice.id }}
													state={{ from: "list" }}
													className="domain-rows__link"
													title={invoice.id}
												>
													<span className="domain-row-link__id" translate="no">
														{invoice.number}
													</span>
												</Link>
											</TableCell>
											<TableCell className="domain-rows__email">
												<Link
													to="/customers/$id"
													params={{ id: invoice.customerId }}
													className="domain-row-link"
													title={invoice.customerId}
												>
													{invoice.customerName ?? (
														<span translate="no">
															{shortId(invoice.customerId)}
														</span>
													)}
												</Link>
											</TableCell>
											<TableCell>
												<InvoiceStatusBadge status={invoice.status} />
											</TableCell>
											<TableCell className="domain-cell--amount">
												{formatMoney(invoice.total, invoice.currency)}
											</TableCell>
											<TableCell className="domain-cell--amount">
												{formatMoney(invoice.amountDue, invoice.currency)}
											</TableCell>
											<TableCell
												className="domain-rows__created"
												title={invoice.dueDate ?? undefined}
											>
												{formatDate(invoice.dueDate)}
											</TableCell>
											<TableCell
												className="domain-rows__created"
												title={invoice.createdAt}
											>
												{formatDate(invoice.createdAt)}
											</TableCell>
										</TableRow>
									))
								)}
							</TableBody>
						</Table>
					</div>

					<div className="domain-pager">
						<span className="domain-pager__range">
							{rows.length === 0
								? null
								: `Showing ${COUNT.format(pager.from)}–${COUNT.format(pager.to)}`}
						</span>

						<div className="domain-pager__controls">
							<Select
								value={String(search.limit)}
								onValueChange={(next: unknown) => {
									const size = Number(next);
									setSearch({
										limit: Number.isFinite(size) ? size : undefined,
										...firstPage,
									});
								}}
							>
								<SelectTrigger
									className="domain-pager__size"
									aria-label="Invoices per page"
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
									if (pager.previous !== null) setSearch(pager.previous);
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
									if (pager.next !== null) setSearch(pager.next);
								}}
							>
								<ChevronRight size={14} aria-hidden="true" />
							</Button>
						</div>
					</div>
				</>
			)}
		</div>
	);
};
```

- [ ] **Step 9: Register the routes** (`packages/studio/ui/src/router.tsx`)

After `:15` add:

```ts
import { InvoiceDetailPage } from "./routes/invoices/detail";
import { InvoicesListPage } from "./routes/invoices/list";
import { invoicesSearchSchema } from "./routes/invoices/search";
```

After `discountDetailRoute` (`:161-165`) add:

```ts
const invoicesRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/invoices",
});

const invoicesListRoute = createRoute({
	getParentRoute: () => invoicesRoute,
	path: "/",
	validateSearch: (input: Record<string, unknown>) =>
		invoicesSearchSchema.parse(input),
	component: InvoicesListPage,
});

const invoiceDetailRoute = createRoute({
	getParentRoute: () => invoicesRoute,
	path: "$id",
	component: InvoiceDetailPage,
});
```

In `routeTree`, after `discountsRoute.addChildren([discountsListRoute, discountDetailRoute]),` (`:277`) add:

```ts
	invoicesRoute.addChildren([invoicesListRoute, invoiceDetailRoute]),
```

- [ ] **Step 10: Back-link and toolbar rule**

`packages/studio/ui/src/routes/customers/errors.tsx`: after `import { initialEventsSearch } from "../events/search";` (`:11`) add `import { initialInvoicesSearch } from "../invoices/search";`. After the `unknown_discount` case (`:93-102`) add:

```tsx
		case "unknown_invoice":
			return (
				<Link
					to="/invoices"
					search={initialInvoicesSearch}
					className={LINK_CLASS}
				>
					Back to invoices
				</Link>
			);
```

`unknown_invoice_line` gets no back-link: it only arrives from a write on a detail that still exists, and that detail reloads (D1).

Append to `packages/studio/ui/src/routes/domain.css`:

```css
/*
 * The invoices toolbar's customer filter sits beside the number search and
 * shrinks with it, so a narrow toolbar wraps controls rather than the page.
 */
.invoice-customer-filter {
	flex: 0 1 240px;
	min-width: 0;
}
```

- [ ] **Step 11: Tests, types, lint**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests` → PASS (every UI test).
Run: `bunx tsc -p packages/studio/ui/tsconfig.json --noEmit` → exit 0. `bunx oxlint packages/studio` → exit 0.

- [ ] **Step 12: Browser pass**

Follow **Browser pass setup** in the section header; tab name `invoices-d3`, `viewport: { width: 1440, height: 900 }`. Use this helper through `tab.evaluate` for every measurement:

```js
const measure = () => {
	const box = (el) => {
		const r = el.getBoundingClientRect();
		return {
			left: Math.round(r.left),
			right: Math.round(r.right),
			top: Math.round(r.top),
			bottom: Math.round(r.bottom),
			mid: Math.round(r.top + r.height / 2),
		};
	};
	const text = (el) => el.textContent.replace(/\s+/g, " ").trim();
	return {
		pageOverflow: document.documentElement.scrollWidth - innerWidth,
		title: document.title,
		headers: [...document.querySelectorAll("table")].map((t) =>
			[...t.querySelectorAll("thead th")].map(text),
		),
		rows: [...document.querySelectorAll(".domain-rows__table tbody tr")].map(
			(tr) => [...tr.cells].map(text),
		),
		toolMids: [...document.querySelectorAll(".domain-list__tools > *")].map(
			(el) => box(el).mid,
		),
		lines: [...document.querySelectorAll(".domain-related-table")].map((t) => {
			const c = t.closest("[data-slot=table-container]");
			return {
				body: [...t.querySelectorAll("tbody tr")].map((tr) =>
					[...tr.cells].map(text),
				),
				foot: [...t.querySelectorAll("tfoot tr")].map((tr) =>
					[...tr.cells].map(text),
				),
				amountRights: [
					...t.querySelectorAll(
						"thead th:nth-child(5), tbody td:nth-child(5), tfoot td:nth-child(2)",
					),
				].map((cell) => box(cell).right),
				container: c && { scroll: c.scrollWidth, client: c.clientWidth },
			};
		}),
	};
};
```

Measure and record:

- **List, unfiltered:** `pageOverflow <= 0`; the first `headers` entry is `["Number","Customer","Status","Total","Amount due","Due date","Created"]`; 20 rows, first `INV-1020`, last `INV-1001`; `title` is `Invoices · Senly Studio`; `toolMids` within 1px of each other on each wrapped row.
- **Status filter:** `Draft` in `Filter by status` → rows exactly `INV-1012`, `INV-1004`. `Uncollectible` → `INV-1019`, `INV-1007`. No other status appears in either.
- **Number search:** type `INV-1004` into `Search invoices by number`; after 300 ms one row and the URL has `number=INV-1004` once (read `tab.url()` before and after the pause). Type `INV-9999` → empty title `No invoice has the number "INV-9999"`, body `The search matches a whole invoice number, like INV-1001.`, a `Clear filters` button that brings back 20 rows.
- **Customer filter:** read INV-1004's customer cell text, type it into `Filter by customer`, choose it → every row's customer cell equals that text; `Clear customer filter` brings back 20 rows.
- **URL healing:** `tab.pushState("/invoices?status=SENT&limit=7")` → status select reads `All statuses`, 20 rows, no error panel.
- **Detail INV-1004:** click its number. `title` starts with `in_4006`; lines `headers` is `["Description","Quantity","Unit amount","VAT","Amount"]`; body rows `Hardware Reader …` (unit `KES 8,500.00`, VAT `KES 1,360.00`, amount `KES 8,500.00`) and `Courier delivery, Nairobi` (VAT `KES 0.00`); `foot` in order: `Subtotal | KES 8,850.00`, `VAT | KES 1,360.00`, `Discount | KES 0.00`, `Total | KES 10,210.00`, `Amount paid | KES 0.00`, `Amount due | KES 10,210.00` (Intl puts a no-break space after `KES`; `text` normalizes it). Every `amountRights` value within 1px of the first.
- **Server-side:** `select subtotal, tax, discount, total, amount_paid, amount_due from invoices where number = 'INV-1004'` → `885000|136000|0|1021000|0|1021000`, the footer's numbers.
- **Other statuses:** INV-1001 shows a `Paid` badge with `data-tone="positive"` and a `Paid` timestamp field; INV-1007 shows `Uncollectible` with `data-tone="negative"`; INV-1003 shows its Payment intents card (links to `/payment-intents/…` or `No payment intents for this invoice yet.`).
- **Unknown id:** `tab.pushState("/invoices/in_00000000-0000-4000-8000-000000000000")` → error panel titled `No such invoice` with a `Back to invoices` link that lands on the list.
- **Customer card:** from INV-1004 click the Customer field link; in that customer's Invoices card click INV-1004's row link → URL ends `/invoices/in_40060000-0003-4000-8000-0000005b8d83`.
- **Widths:** `tab.emulate({ viewport: { width: 360, height: 800 } })`, then `measure()` on the list and on INV-1004: `pageOverflow <= 0` on both; the lines `container.scroll` may exceed `container.client` (it scrolls in its own box).
- **Both themes:** with the shell's theme control, for a `Draft`, `Paid` and `Uncollectible` badge, one footer label cell and one footer amount, read `getComputedStyle(el).color` and the nearest ancestor's non-transparent `background-color`; compute WCAG contrast (convert `color(srgb r g b)` channels ×255). Record every ratio; each must be ≥ 4.5 in light and dark.

- [ ] **Step 13: Commit**

```bash
bunx oxfmt packages/studio/ui/src/components/catalog-pickers.tsx packages/studio/ui/src/routes/invoices/detail.tsx packages/studio/ui/src/routes/invoices/list.tsx packages/studio/ui/src/routes/domain.css packages/studio/ui/src/router.tsx packages/studio/ui/src/shell/nav.ts packages/studio/ui/src/routes/customers/detail.tsx packages/studio/ui/src/routes/customers/errors.tsx packages/studio/ui/tests/router-phase3.test.ts packages/studio/ui/tests/customer-detail-phase3.test.ts
git add packages/studio/ui/src/components/catalog-pickers.tsx packages/studio/ui/src/routes/invoices/detail.tsx packages/studio/ui/src/routes/invoices/list.tsx packages/studio/ui/src/routes/domain.css packages/studio/ui/src/router.tsx packages/studio/ui/src/shell/nav.ts packages/studio/ui/src/routes/customers/detail.tsx packages/studio/ui/src/routes/customers/errors.tsx packages/studio/ui/tests/router-phase3.test.ts packages/studio/ui/tests/customer-detail-phase3.test.ts
git commit -m "feat(studio): invoice list and detail pages" -m "Invoices were a disabled nav entry and a customer's invoice rows opened the database explorer. Studio now lists invoices by status, customer and number and shows each one's lines, totals, payment intents and events."
```

---

### Task D4: Invoice writes — sheets, dialogs and actions

**Files:**

- Modify: `packages/studio/ui/src/components/catalog-pickers.tsx` (two imports; append `LinePriceChoices` and `LinePricePicker` at the end of the file)
- Create: `packages/studio/ui/src/routes/invoices/write.tsx`
- Modify: `packages/studio/ui/src/routes/invoices/detail.tsx` (imports; replace D3's `LinesCard` and `InvoiceDetailPage`)
- Modify: `packages/studio/ui/src/routes/invoices/list.tsx` (imports; the New invoice button and sheet)

**Interfaces:**

- Consumes: D1's mutation hooks and `isStaleInvoiceWrite`; D2's `invoiceActionsFor`, `InvoiceActionOffer`, form logic and `PickedPrice`; D3's `CustomerSelect`, `TotalsFooter`, `LineDescription`; existing `DiscardGuard` (`routes/customers/write.tsx:452`), `SubmitButton` (`routes/prices/write.tsx:739`), `keepNumberText` (`lib/number-text.ts:27`), `usePrice`, `useProduct`, `usePriceList`, `useProductList`, `useConnection`.
- Produces: `LinePricePicker({ name, priceId: string | null, disabled, onPick: (pick: PickedPrice | null) => void })`; `InvoiceCreateSheet({ open, onOpenChange })`, `InvoiceEditSheet({ invoice, open, onOpenChange })`, `InvoiceLineSheet({ invoice, line: InvoiceLine | null, open, onOpenChange })`, `InvoiceFinalActionDialog({ invoice, action: "void" | "mark_uncollectible", open, onOpenChange })`, `InvoiceLineRemoveDialog({ invoice, line, open, onOpenChange })`.

Behaviour and verbatim copy:

- Header actions follow `invoiceActionsFor`. Draft: Edit, Void, Finalize. Open: Void, Mark uncollectible. Finalize is the one filled button and sits last; the others are outline. Add line sits on the Lines card's head; Edit and Remove sit on each draft line.
- Every write control is disabled, never hidden, under `handshake.readOnly`, its accessible name ending ` — unavailable, this connector is read-only`. An empty draft's Finalize is disabled with accessible name and title `Finalize — add a line first`, and the Lines card says `No lines yet. A draft needs at least one line before it can be finalized.`
- Void dialog: title `Void this invoice?`, body `Voiding INV-1004 is final: it can't be edited, finalized or paid afterwards. Nothing is charged or refunded.`, button `Void invoice`.
- Mark uncollectible dialog: title `Mark this invoice uncollectible?`, body `Marking INV-1003 uncollectible is final: it records that its amount due won't be collected. Nothing is charged or refunded.`, button `Mark uncollectible`.
- Remove line dialog: title `Remove this line?`, body `Removes "Setup fee" from INV-1004 and recalculates its totals.`, button `Remove line`.
- Toasts: `Draft invoice created`, `Invoice updated`, `Invoice finalized`, `Invoice voided`, `Invoice marked uncollectible`, `Line added`, `Line updated`, `Line removed`; each carries the invoice number or the line description.
- Line sheet VAT note (a polite status region): free text → `Free-text line: no VAT is added.`; a priced line → `VAT 16% from Hardware Reader, added when the line is saved.`; a product with no rate → `Priority Support has no VAT rate, so this line is not taxed.`
- A write refused with `invoice_not_draft`, `invoice_status_changed` or `unknown_invoice_line` closes its sheet or dialog without the discard guard; D1's hook has already reloaded the invoice. Every other failure keeps the sheet open with its values; the shared toast explains it.

- [ ] **Step 1: `LinePricePicker`** (`packages/studio/ui/src/components/catalog-pickers.tsx`)

After the combobox import (`:4-11`) add `import { RadioGroup, RadioGroupItem } from "@senly/ui/radio-group";`. After `:24` add `import type { PickedPrice } from "../routes/invoices/write-form";`. Append at the end of the file:

```tsx
/**
 * A product's active prices that bill one unit amount, as radios. A line
 * bills quantity × unit amount, so a tiered or volume price has nothing to
 * put in the box and is left out.
 */
const LinePriceChoices = ({
	product,
	value,
	disabled,
	onChoose,
	onAnnounce,
}: {
	product: { id: string; name: string };
	value: string | null;
	disabled: boolean;
	onChoose: (price: PriceSummary) => void;
	onAnnounce: (text: string) => void;
}): ReactElement => {
	const client = useDomainClient();
	const prices = usePriceList(client, {
		product: product.id,
		status: "active",
		limit: DOMAIN_LIST_LIMIT_MAX,
	});
	// Placeholder data is another product's prices, as in PriceChecklist.
	const rows = prices.isPlaceholderData
		? undefined
		: prices.data?.data.filter((price) => price.unitAmount !== null);
	const settled = !prices.isFetching && rows !== undefined;
	const count = rows?.length ?? 0;
	const sentence =
		count === 0
			? `${product.name} has no active price with a single unit amount.`
			: count === 1
				? `1 price for ${product.name}.`
				: `${count} prices for ${product.name}.`;

	useEffect(() => {
		if (settled) onAnnounce(sentence);
	}, [settled, sentence, onAnnounce]);

	if (prices.error !== null) {
		return (
			<LoadFailed
				message={`Couldn't load the prices of ${product.name}.`}
				onRetry={() => {
					void prices.refetch();
				}}
			/>
		);
	}
	if (rows === undefined) {
		return (
			<p className="price-sheet__notice" aria-busy="true">
				Loading prices…
			</p>
		);
	}
	if (rows.length === 0) {
		return <p className="price-sheet__notice">{sentence}</p>;
	}
	return (
		<RadioGroup
			className="catalog-picker__checklist"
			aria-label={`Prices of ${product.name}`}
			value={value}
			disabled={disabled}
			onValueChange={(next: unknown) => {
				const price = rows.find((row) => row.id === next);
				if (price !== undefined) onChoose(price);
			}}
		>
			{rows.map((price) => (
				<label key={price.id} className="price-sheet__check">
					<RadioGroupItem value={price.id} />
					<span className="catalog-picker__check-label">
						{priceLabel(price)}
					</span>
				</label>
			))}
		</RadioGroup>
	);
};

/**
 * A line's optional price: search a product, then choose one of its prices.
 * Choosing hands the sheet the price and the product's name; Unlink price
 * turns the line back into free text and leaves the boxes as they are.
 */
export const LinePricePicker = ({
	name,
	priceId,
	disabled,
	onPick,
}: {
	name: string;
	/** The price the line is linked to now, chosen here or saved before. */
	priceId: string | null;
	disabled: boolean;
	onPick: (pick: PickedPrice | null) => void;
}): ReactElement => {
	const client = useDomainClient();
	const [applied, setApplied] = useState("");
	const search = useSearchTerm(applied, setApplied);
	const settled = applied.trim();
	const [open, setOpen] = useState(false);
	const [product, setProduct] = useState<{ id: string; name: string } | null>(
		null,
	);
	const [linkedLabel, setLinkedLabel] = useState<string | null>(null);
	const [pricesAnnouncement, setPricesAnnouncement] = useState("");

	const results = useProductList(client, {
		limit: PICKER_LIMIT,
		search: settled === "" ? undefined : settled,
	});
	const products = results.data?.data ?? [];
	const names = new Map(products.map((row) => [row.id, row.name]));
	const searchSettled = !results.isFetching && results.data !== undefined;

	let announcement = "";
	if (open && searchSettled) {
		announcement =
			products.length === 0
				? PRODUCT_WORDING.none(settled)
				: PRODUCT_WORDING.found(
						products.length,
						results.data?.hasMore ?? false,
					);
	} else if (!open && product !== null) {
		announcement = pricesAnnouncement;
	}

	return (
		<div className="catalog-picker">
			{results.error === null ? null : (
				<LoadFailed
					message={PRODUCT_WORDING.failed}
					onRetry={() => {
						void results.refetch();
					}}
				/>
			)}
			<Combobox
				items={products.map((row) => row.id)}
				value={product?.id ?? null}
				disabled={disabled}
				filter={null}
				itemToStringLabel={(id: unknown) =>
					names.get(String(id)) ??
					(product !== null && product.id === id ? product.name : String(id))
				}
				onOpenChange={(next: boolean) => setOpen(next)}
				onInputValueChange={(next: string) => search.change(next)}
				onValueChange={(next: unknown) => {
					const id = typeof next === "string" ? next : null;
					setPricesAnnouncement("");
					setProduct(id === null ? null : { id, name: names.get(id) ?? id });
				}}
			>
				<ComboboxInput
					name={name}
					aria-label="Product whose price the line bills"
					placeholder="Search products by name"
					autoComplete="off"
					spellCheck={false}
					maxLength={SEARCH_MAX_LENGTH}
					onKeyDown={(event) => {
						if (event.key === "Enter") search.submit();
					}}
				/>
				<ComboboxContent aria-busy={results.isFetching}>
					<ComboboxEmpty>
						{results.isFetching
							? PRODUCT_WORDING.searching
							: PRODUCT_WORDING.none(settled)}
					</ComboboxEmpty>
					<ComboboxList>
						{(id: string) => (
							<ComboboxItem key={id} value={id}>
								{names.get(id) ?? id}
							</ComboboxItem>
						)}
					</ComboboxList>
				</ComboboxContent>
			</Combobox>
			{product === null ? null : (
				<LinePriceChoices
					key={product.id}
					product={product}
					value={priceId}
					disabled={disabled}
					onChoose={(price) => {
						setLinkedLabel(`${product.name} · ${priceLabel(price)}`);
						onPick({ price, productName: product.name });
					}}
					onAnnounce={setPricesAnnouncement}
				/>
			)}
			{priceId === null ? null : (
				<div className="price-sheet__notice">
					<span translate={linkedLabel === null ? "no" : undefined}>
						{`Linked to ${linkedLabel ?? shortId(priceId)}`}
					</span>
					<Button
						variant="outline"
						size="sm"
						disabled={disabled}
						onClick={() => {
							setLinkedLabel(null);
							onPick(null);
						}}
					>
						Unlink price
					</Button>
				</div>
			)}
			<Announcer text={announcement} />
		</div>
	);
};
```

- [ ] **Step 2: Create `packages/studio/ui/src/routes/invoices/write.tsx`**

Sheets mirror `routes/discounts/write.tsx` (`DiscountCreateSheet` `:556-650`, `DiscountEditSheet` `:663-802`); the confirm dialogs mirror `PriceArchiveDialog` (`routes/prices/write.tsx:1087-1145`).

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
import { Field, FieldControl, FieldError, FieldLabel } from "@senly/ui/field";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import {
	Sheet,
	SheetClose,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
} from "@senly/ui/sheet";
import { Textarea } from "@senly/ui/textarea";
import { toast } from "@senly/ui/toast";
import { useNavigate } from "@tanstack/react-router";
import { LoaderCircle } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { ChangeEvent, ReactElement, RefObject } from "react";

import type {
	InvoiceCollectionMethod,
	InvoiceFull,
	InvoiceLine,
} from "../../../../src/lanes/domain/contract";
import {
	CustomerSelect,
	LinePricePicker,
} from "../../components/catalog-pickers";
import { isStaleInvoiceWrite } from "../../lib/domain-errors";
import { keepNumberText } from "../../lib/number-text";
import {
	useCreateInvoice,
	useCreateInvoiceLine,
	useDeleteInvoiceLine,
	useMarkInvoiceUncollectible,
	usePrice,
	useProduct,
	useUpdateInvoice,
	useUpdateInvoiceLine,
	useVoidInvoice,
} from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { DiscardGuard } from "../customers/write";
import { SubmitButton } from "../prices/write";
import {
	COLLECTION_METHOD_LABELS,
	emptyInvoiceForm,
	emptyLineForm,
	invoiceCreateDirty,
	invoiceEditDirty,
	invoiceEditForm,
	invoiceUpdatePatch,
	lineFormDirty,
	lineFormFrom,
	lineUpdatePatch,
	validateInvoiceCreate,
	validateLineCreate,
	withPickedPrice,
} from "./write-form";
import type {
	InvoiceEditValues,
	InvoiceFormErrors,
	InvoiceFormValues,
	LineFormErrors,
	LineFormValues,
} from "./write-form";

/** Reading order of the boxes an invalid submit can land in. */
const CREATE_ORDER: readonly string[] = ["customer", "daysUntilDue"];
const EDIT_ORDER: readonly string[] = ["daysUntilDue"];
const LINE_ORDER: readonly string[] = ["description", "quantity", "unitAmount"];

/**
 * Puts focus on the first box an invalid submit flagged: the sheet body
 * scrolls, so an error above the footer would otherwise go unseen. The
 * customer sheets' `useInvalidFocus` also walks metadata rows, which these
 * forms don't have and its error type requires.
 */
const focusFirstInvalid = (
	body: RefObject<HTMLDivElement | null>,
	order: readonly string[],
	errors: Readonly<Record<string, string | undefined>>,
): void => {
	const name = order.find((field) => errors[field] !== undefined);
	if (name === undefined) return;
	body.current?.querySelector<HTMLElement>(`[name="${name}"]`)?.focus();
};

const isCollectionMethod = (value: unknown): value is InvoiceCollectionMethod =>
	value === "CHARGE_AUTOMATICALLY" || value === "SEND_INVOICE";

/** A number box: letters never land, a stray `.` reaches validation. */
const NumberField = ({
	name,
	label,
	value,
	error,
	disabled,
	inputMode,
	placeholder,
	onChange,
}: {
	name: string;
	label: string;
	value: string;
	error: string | undefined;
	disabled: boolean;
	inputMode: "numeric" | "decimal";
	placeholder?: string;
	onChange: (value: string) => void;
}): ReactElement => (
	<Field name={name} invalid={error !== undefined}>
		<FieldLabel>{label}</FieldLabel>
		<FieldControl
			inputMode={inputMode}
			value={value}
			placeholder={placeholder}
			disabled={disabled}
			autoComplete="off"
			spellCheck={false}
			onChange={(event: ChangeEvent<HTMLInputElement>) =>
				onChange(keepNumberText(event.target))
			}
		/>
		<FieldError match={error !== undefined}>{error}</FieldError>
	</Field>
);

/** The invoice's description; Cmd/Ctrl+Enter submits. */
const DescriptionField = ({
	value,
	disabled,
	onChange,
	onSubmit,
}: {
	value: string;
	disabled: boolean;
	onChange: (value: string) => void;
	onSubmit: () => void;
}): ReactElement => {
	const id = useId();
	return (
		<Field name="description" className="customer-sheet__grid--full">
			<FieldLabel htmlFor={id}>Description</FieldLabel>
			<Textarea
				id={id}
				name="description"
				rows={3}
				value={value}
				disabled={disabled}
				onChange={(event) => onChange(event.target.value)}
				onKeyDown={(event) => {
					if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
						onSubmit();
					}
				}}
			/>
		</Field>
	);
};

/** Collection method, and the days box only Send invoice uses. */
const MethodFields = ({
	values,
	errors,
	disabled,
	onChange,
}: {
	values: InvoiceEditValues;
	errors: InvoiceFormErrors;
	disabled: boolean;
	onChange: (patch: Partial<InvoiceEditValues>) => void;
}): ReactElement => (
	<>
		<Field name="collectionMethod">
			<FieldLabel>Collection method</FieldLabel>
			<Select
				items={COLLECTION_METHOD_LABELS}
				value={values.collectionMethod}
				disabled={disabled}
				onValueChange={(next: unknown) => {
					if (isCollectionMethod(next)) onChange({ collectionMethod: next });
				}}
			>
				<SelectTrigger aria-label="Collection method">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value="CHARGE_AUTOMATICALLY">
						{COLLECTION_METHOD_LABELS.CHARGE_AUTOMATICALLY}
					</SelectItem>
					<SelectItem value="SEND_INVOICE">
						{COLLECTION_METHOD_LABELS.SEND_INVOICE}
					</SelectItem>
				</SelectContent>
			</Select>
		</Field>
		{values.collectionMethod === "SEND_INVOICE" ? (
			<NumberField
				name="daysUntilDue"
				label="Days until due"
				inputMode="numeric"
				value={values.daysUntilDue}
				error={errors.daysUntilDue}
				disabled={disabled}
				onChange={(daysUntilDue) => onChange({ daysUntilDue })}
			/>
		) : null}
	</>
);

/** Closes a sheet or dialog whose invoice moved on; the page has reloaded. */
const closeIfStale =
	(onOpenChange: (open: boolean) => void) =>
	(error: Error): void => {
		if (isStaleInvoiceWrite(error)) onOpenChange(false);
	};

/**
 * A failed write leaves the sheet open with the typed values intact; the
 * toast the mutation cache raises explains it.
 */
export const InvoiceCreateSheet = ({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const navigate = useNavigate();
	const create = useCreateInvoice(client);
	const [values, setValues] = useState<InvoiceFormValues>(emptyInvoiceForm);
	const [errors, setErrors] = useState<InvoiceFormErrors>({});
	const [discarding, setDiscarding] = useState(false);
	const body = useRef<HTMLDivElement>(null);

	const change = (patch: Partial<InvoiceFormValues>): void =>
		setValues((current) => ({ ...current, ...patch }));

	const submit = (): void => {
		if (create.isPending) return;
		const verdict = validateInvoiceCreate(values);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			focusFirstInvalid(body, CREATE_ORDER, verdict.errors);
			return;
		}
		setErrors({});
		create.mutate(verdict.input, {
			onSuccess: (invoice) => {
				toast({ title: "Draft invoice created", description: invoice.number });
				setValues(emptyInvoiceForm());
				onOpenChange(false);
				// A new draft has no lines, and its page is where they are added.
				void navigate({ to: "/invoices/$id", params: { id: invoice.id } });
			},
		});
	};

	const discard = (): void => {
		setDiscarding(false);
		setValues(emptyInvoiceForm());
		setErrors({});
		onOpenChange(false);
	};

	const close = (next: boolean): void => {
		if (next) {
			onOpenChange(true);
			return;
		}
		if (invoiceCreateDirty(values)) {
			setDiscarding(true);
			return;
		}
		onOpenChange(false);
	};

	return (
		<Sheet open={open} onOpenChange={close}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>New invoice</SheetTitle>
					<SheetDescription>
						Creates a draft. Add its lines on the invoice's page, then finalize
						it.
					</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body" ref={body}>
					<div className="customer-sheet__section">
						<div className="customer-sheet__grid">
							<Field
								name="customer"
								invalid={errors.customer !== undefined}
								className="customer-sheet__grid--full"
							>
								<FieldLabel>Customer</FieldLabel>
								<CustomerSelect
									name="customer"
									label="Customer"
									placeholder="Search by name, email or phone"
									value={values.customerId}
									invalid={errors.customer !== undefined}
									disabled={create.isPending}
									onValueChange={(customerId) => change({ customerId })}
								/>
								<FieldError match={errors.customer !== undefined}>
									{errors.customer}
								</FieldError>
							</Field>
							<MethodFields
								values={values}
								errors={errors}
								disabled={create.isPending}
								onChange={change}
							/>
							<DescriptionField
								value={values.description}
								disabled={create.isPending}
								onChange={(description) => change({ description })}
								onSubmit={submit}
							/>
						</div>
					</div>
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<SubmitButton pending={create.isPending} onClick={submit}>
						Create invoice
					</SubmitButton>
				</SheetFooter>
				<DiscardGuard
					open={discarding}
					onOpenChange={setDiscarding}
					onDiscard={discard}
				/>
			</SheetContent>
		</Sheet>
	);
};

type EditForm = { shown: InvoiceEditValues; values: InvoiceEditValues };

const editFormFor = (invoice: InvoiceFull): EditForm => {
	const shown = invoiceEditForm(invoice);
	return { shown, values: shown };
};

/** A draft's collection method, days until due and description. */
export const InvoiceEditSheet = ({
	invoice,
	open,
	onOpenChange,
}: {
	invoice: InvoiceFull;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const update = useUpdateInvoice(client, invoice.id);
	const [form, setForm] = useState<EditForm>(() => editFormFor(invoice));
	const [errors, setErrors] = useState<InvoiceFormErrors>({});
	const [discarding, setDiscarding] = useState(false);
	const [seeded, setSeeded] = useState(open);
	const body = useRef<HTMLDivElement>(null);

	// Opening again re-reads the invoice, which may have changed meanwhile.
	if (seeded !== open) {
		setSeeded(open);
		if (open) {
			setForm(editFormFor(invoice));
			setErrors({});
		}
	}

	const change = (patch: Partial<InvoiceEditValues>): void =>
		setForm((current) => ({
			...current,
			values: { ...current.values, ...patch },
		}));

	const submit = (): void => {
		if (update.isPending) return;
		const verdict = invoiceUpdatePatch(form.shown, form.values);
		// Nothing changed is not a request: the update refuses an empty body.
		if (verdict.state === "unchanged") {
			onOpenChange(false);
			return;
		}
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			focusFirstInvalid(body, EDIT_ORDER, verdict.errors);
			return;
		}
		setErrors({});
		update.mutate(verdict.input, {
			onSuccess: (saved) => {
				toast({ title: "Invoice updated", description: saved.number });
				onOpenChange(false);
			},
			onError: closeIfStale(onOpenChange),
		});
	};

	const discard = (): void => {
		setDiscarding(false);
		setForm(editFormFor(invoice));
		setErrors({});
		onOpenChange(false);
	};

	const close = (next: boolean): void => {
		if (next) {
			onOpenChange(true);
			return;
		}
		if (invoiceEditDirty(form.shown, form.values)) {
			setDiscarding(true);
			return;
		}
		onOpenChange(false);
	};

	return (
		<Sheet open={open} onOpenChange={close}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Edit invoice</SheetTitle>
					<SheetDescription>
						Lines are added and edited on the invoice's page.
					</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body" ref={body}>
					<div className="customer-sheet__section">
						<div className="customer-sheet__grid">
							<MethodFields
								values={form.values}
								errors={errors}
								disabled={update.isPending}
								onChange={change}
							/>
							<DescriptionField
								value={form.values.description}
								disabled={update.isPending}
								onChange={(description) => change({ description })}
								onSubmit={submit}
							/>
						</div>
					</div>
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<SubmitButton pending={update.isPending} onClick={submit}>
						Save changes
					</SubmitButton>
				</SheetFooter>
				<DiscardGuard
					open={discarding}
					onOpenChange={setDiscarding}
					onDiscard={discard}
				/>
			</SheetContent>
		</Sheet>
	);
};
```

Continue `write.tsx` below `InvoiceEditSheet`:

```tsx
/**
 * The VAT the line will carry. The SDK takes it from the price's product
 * when the line is saved, so this reads the same product; a free-text line
 * carries none. One stable status region, so a screen reader hears changes.
 */
const LineVat = ({ priceId }: { priceId: string | null }): ReactElement => (
	<p className="price-sheet__notice" role="status">
		{priceId === null ? (
			"Free-text line: no VAT is added."
		) : (
			<PricedLineVat priceId={priceId} />
		)}
	</p>
);

const PricedLineVat = ({ priceId }: { priceId: string }): ReactElement => {
	const client = useDomainClient();
	const price = usePrice(client, priceId);
	const productId = price.data?.price.productId ?? null;
	const product = useProduct(client, productId ?? "", productId !== null);
	if (price.error !== null || product.error !== null) {
		return (
			<>
				Couldn't load the product's VAT rate. The line still takes it when
				saved.
			</>
		);
	}
	if (product.data === undefined) return <>Loading the VAT rate…</>;
	const { name, tax } = product.data.product;
	return (
		<>
			{tax === null || tax === 0
				? `${name} has no VAT rate, so this line is not taxed.`
				: `VAT ${tax}% from ${name}, added when the line is saved.`}
		</>
	);
};

type LineForm = { shown: LineFormValues; values: LineFormValues };

const lineFormFor = (line: InvoiceLine | null): LineForm => {
	const shown = line === null ? emptyLineForm() : lineFormFrom(line);
	return { shown, values: shown };
};

/** Adds a line when `line` is null, edits it otherwise. */
export const InvoiceLineSheet = ({
	invoice,
	line,
	open,
	onOpenChange,
}: {
	invoice: InvoiceFull;
	line: InvoiceLine | null;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const create = useCreateInvoiceLine(client, invoice.id);
	const update = useUpdateInvoiceLine(client, invoice.id);
	const pending = create.isPending || update.isPending;
	const [form, setForm] = useState<LineForm>(() => lineFormFor(line));
	const [errors, setErrors] = useState<LineFormErrors>({});
	const [discarding, setDiscarding] = useState(false);
	const lineId = line?.id ?? null;
	const [seeded, setSeeded] = useState({ open, lineId });
	const body = useRef<HTMLDivElement>(null);

	// Opening again, or for another line, starts from what is saved now.
	if (seeded.open !== open || seeded.lineId !== lineId) {
		setSeeded({ open, lineId });
		if (open) {
			setForm(lineFormFor(line));
			setErrors({});
		}
	}

	const change = (patch: Partial<LineFormValues>): void =>
		setForm((current) => ({
			...current,
			values: { ...current.values, ...patch },
		}));

	const invalid = (next: LineFormErrors): void => {
		setErrors(next);
		focusFirstInvalid(body, LINE_ORDER, next);
	};

	const submit = (): void => {
		if (pending) return;
		if (line === null) {
			const verdict = validateLineCreate(form.values);
			if (verdict.state === "invalid") {
				invalid(verdict.errors);
				return;
			}
			setErrors({});
			create.mutate(verdict.input, {
				onSuccess: (saved) => {
					toast({ title: "Line added", description: saved.description });
					onOpenChange(false);
				},
				onError: closeIfStale(onOpenChange),
			});
			return;
		}
		const verdict = lineUpdatePatch(form.shown, form.values);
		if (verdict.state === "unchanged") {
			onOpenChange(false);
			return;
		}
		if (verdict.state === "invalid") {
			invalid(verdict.errors);
			return;
		}
		setErrors({});
		update.mutate(
			{ lineId: line.id, patch: verdict.input },
			{
				onSuccess: (saved) => {
					toast({ title: "Line updated", description: saved.description });
					onOpenChange(false);
				},
				onError: closeIfStale(onOpenChange),
			},
		);
	};

	const discard = (): void => {
		setDiscarding(false);
		setForm(lineFormFor(line));
		setErrors({});
		onOpenChange(false);
	};

	const close = (next: boolean): void => {
		if (next) {
			onOpenChange(true);
			return;
		}
		if (lineFormDirty(form.shown, form.values)) {
			setDiscarding(true);
			return;
		}
		onOpenChange(false);
	};

	return (
		<Sheet open={open} onOpenChange={close}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>{line === null ? "Add line" : "Edit line"}</SheetTitle>
					<SheetDescription>
						{`${invoice.number}'s totals are recalculated when the line is saved.`}
					</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body" ref={body}>
					<div className="customer-sheet__section">
						<h3 className="customer-sheet__section-title">Price</h3>
						<Field name="price">
							<FieldLabel>Price (optional)</FieldLabel>
							<LinePricePicker
								name="price"
								priceId={form.values.priceId}
								disabled={pending}
								onPick={(pick) =>
									setForm((current) => ({
										...current,
										values: withPickedPrice(current.values, pick),
									}))
								}
							/>
						</Field>
						<LineVat priceId={form.values.priceId} />
					</div>
					<div className="customer-sheet__section">
						<h3 className="customer-sheet__section-title">Line</h3>
						<div className="customer-sheet__grid">
							<Field
								name="description"
								invalid={errors.description !== undefined}
								className="customer-sheet__grid--full"
							>
								<FieldLabel>Description</FieldLabel>
								<FieldControl
									value={form.values.description}
									disabled={pending}
									autoComplete="off"
									onChange={(event: ChangeEvent<HTMLInputElement>) =>
										change({ description: event.target.value })
									}
								/>
								<FieldError match={errors.description !== undefined}>
									{errors.description}
								</FieldError>
							</Field>
							<NumberField
								name="quantity"
								label="Quantity"
								inputMode="numeric"
								value={form.values.quantity}
								error={errors.quantity}
								disabled={pending}
								onChange={(quantity) => change({ quantity })}
							/>
							<NumberField
								name="unitAmount"
								label={`Unit amount (${invoice.currency})`}
								inputMode="decimal"
								placeholder="0.00"
								value={form.values.unitAmount}
								error={errors.unitAmount}
								disabled={pending}
								onChange={(unitAmount) => change({ unitAmount })}
							/>
						</div>
					</div>
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<SubmitButton pending={pending} onClick={submit}>
						{line === null ? "Add line" : "Save line"}
					</SubmitButton>
				</SheetFooter>
				<DiscardGuard
					open={discarding}
					onOpenChange={setDiscarding}
					onDiscard={discard}
				/>
			</SheetContent>
		</Sheet>
	);
};

export type FinalAction = "void" | "mark_uncollectible";

const FINAL_ACTIONS: Record<
	FinalAction,
	{
		title: string;
		body: (number: string) => string;
		button: string;
		done: string;
	}
> = {
	void: {
		title: "Void this invoice?",
		body: (number) =>
			`Voiding ${number} is final: it can't be edited, finalized or paid afterwards. Nothing is charged or refunded.`,
		button: "Void invoice",
		done: "Invoice voided",
	},
	mark_uncollectible: {
		title: "Mark this invoice uncollectible?",
		body: (number) =>
			`Marking ${number} uncollectible is final: it records that its amount due won't be collected. Nothing is charged or refunded.`,
		button: "Mark uncollectible",
		done: "Invoice marked uncollectible",
	},
};

/** Void and Mark uncollectible are final, so both are confirmed. */
export const InvoiceFinalActionDialog = ({
	invoice,
	action,
	open,
	onOpenChange,
}: {
	invoice: InvoiceFull;
	action: FinalAction;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const voidInvoice = useVoidInvoice(client, invoice.id);
	const markUncollectible = useMarkInvoiceUncollectible(client, invoice.id);
	const mutation = action === "void" ? voidInvoice : markUncollectible;
	const copy = FINAL_ACTIONS[action];

	const submit = (): void => {
		mutation.mutate(undefined, {
			onSuccess: () => {
				toast({ title: copy.done, description: invoice.number });
				onOpenChange(false);
			},
			onError: closeIfStale(onOpenChange),
		});
	};

	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent className="domain-write">
				<AlertDialogHeader>
					<AlertDialogTitle>{copy.title}</AlertDialogTitle>
					<AlertDialogDescription>
						{copy.body(invoice.number)}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</AlertDialogClose>
					<Button
						variant="destructive"
						size="sm"
						disabled={mutation.isPending}
						aria-busy={mutation.isPending}
						onClick={submit}
					>
						{mutation.isPending ? (
							<LoaderCircle
								className="domain-spin"
								aria-hidden="true"
								data-icon="inline-start"
							/>
						) : null}
						{copy.button}
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};

/** Removing a line has no undo, so it is confirmed like the final actions. */
export const InvoiceLineRemoveDialog = ({
	invoice,
	line,
	open,
	onOpenChange,
}: {
	invoice: InvoiceFull;
	line: InvoiceLine;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const remove = useDeleteInvoiceLine(client, invoice.id);

	const submit = (): void => {
		remove.mutate(line.id, {
			onSuccess: () => {
				toast({ title: "Line removed", description: line.description });
				onOpenChange(false);
			},
			onError: closeIfStale(onOpenChange),
		});
	};

	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent className="domain-write">
				<AlertDialogHeader>
					<AlertDialogTitle>Remove this line?</AlertDialogTitle>
					<AlertDialogDescription>
						{`Removes "${line.description}" from ${invoice.number} and recalculates its totals.`}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</AlertDialogClose>
					<Button
						variant="destructive"
						size="sm"
						disabled={remove.isPending}
						aria-busy={remove.isPending}
						onClick={submit}
					>
						{remove.isPending ? (
							<LoaderCircle
								className="domain-spin"
								aria-hidden="true"
								data-icon="inline-start"
							/>
						) : null}
						Remove line
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};
```

- [ ] **Step 3: Wire the actions into the detail** (`packages/studio/ui/src/routes/invoices/detail.tsx`)

Imports: add `import { Button } from "@senly/ui/button";` and `import { toast } from "@senly/ui/toast";`; change the lucide import to `import { ArrowLeft, LoaderCircle, Pencil, Plus, Trash2 } from "lucide-react";`; add `import { useState } from "react";`; change `import { useInvoice } from "../../lib/queries";` to `import { useFinalizeInvoice, useInvoice } from "../../lib/queries";`; add `import { useConnection } from "../../shell/connection";`, and below `import { initialInvoicesSearch } from "./search";`:

```ts
import { invoiceActionsFor } from "./actions";
import type { InvoiceAction } from "./actions";
import {
	InvoiceEditSheet,
	InvoiceFinalActionDialog,
	InvoiceLineRemoveDialog,
	InvoiceLineSheet,
} from "./write";
import type { FinalAction } from "./write";
```

Replace D3's `LinesCard` with:

```tsx
const LinesCard = ({
	invoice,
	lines,
	editable,
	readOnly,
	onAdd,
	onEdit,
	onRemove,
}: {
	invoice: InvoiceFull;
	lines: InvoiceLine[];
	/** A draft: the card carries Add line, each row Edit and Remove. */
	editable: boolean;
	readOnly: boolean;
	onAdd: () => void;
	onEdit: (line: InvoiceLine) => void;
	onRemove: (line: InvoiceLine) => void;
}): ReactElement => {
	const money = (minor: number): string => formatMoney(minor, invoice.currency);
	const rowLabel = (action: string, line: InvoiceLine): string =>
		readOnly
			? `${action} "${line.description}" — unavailable, this connector is read-only`
			: `${action} "${line.description}"`;
	const title = (
		<h2 className="domain-card__title">
			Lines
			<Badge variant="secondary">{lines.length}</Badge>
		</h2>
	);
	return (
		<Card className="domain-card">
			{/* The head row pushes its last child to the trailing edge, so a
			    card without Add line keeps its title bare. */}
			{editable ? (
				<div className="domain-card__head">
					{title}
					<Button
						variant="outline"
						size="sm"
						disabled={readOnly}
						focusableWhenDisabled
						aria-label={
							readOnly
								? "Add line — unavailable, this connector is read-only"
								: "Add line"
						}
						onClick={onAdd}
					>
						<Plus size={13} aria-hidden="true" data-icon="inline-start" />
						Add line
					</Button>
				</div>
			) : (
				title
			)}
			{lines.length === 0 ? (
				<p className="domain-panel__empty">
					{invoice.status === "DRAFT"
						? "No lines yet. A draft needs at least one line before it can be finalized."
						: "This invoice has no lines."}
				</p>
			) : (
				<Table className="domain-related-table">
					<TableHeader>
						<TableRow>
							<TableHead>Description</TableHead>
							<TableHead className="domain-cell--amount">Quantity</TableHead>
							<TableHead className="domain-cell--amount">Unit amount</TableHead>
							<TableHead className="domain-cell--amount">VAT</TableHead>
							<TableHead className="domain-cell--amount">Amount</TableHead>
							{editable ? (
								// Named, not captioned: an absolutely placed hidden label
								// escapes the table's scroll box and widens the page.
								<TableHead
									className="domain-cell--actions"
									aria-label="Actions"
								/>
							) : null}
						</TableRow>
					</TableHeader>
					<TableBody>
						{lines.map((line) => (
							<TableRow key={line.id}>
								<TableCell>
									<LineDescription line={line} />
								</TableCell>
								<TableCell className="domain-cell--amount">
									{COUNT.format(line.quantity)}
								</TableCell>
								<TableCell className="domain-cell--amount">
									{money(line.unitAmount)}
								</TableCell>
								<TableCell className="domain-cell--amount">
									{money(line.taxAmount)}
								</TableCell>
								<TableCell className="domain-cell--amount">
									{money(line.amount)}
								</TableCell>
								{editable ? (
									<TableCell className="domain-cell--actions">
										<span className="domain-cell__actions">
											<Button
												variant="ghost"
												size="icon-sm"
												disabled={readOnly}
												aria-label={rowLabel("Edit", line)}
												title={rowLabel("Edit", line)}
												onClick={() => onEdit(line)}
											>
												<Pencil aria-hidden="true" />
											</Button>
											<Button
												variant="ghost"
												size="icon-sm"
												disabled={readOnly}
												aria-label={rowLabel("Remove", line)}
												title={rowLabel("Remove", line)}
												onClick={() => onRemove(line)}
											>
												<Trash2 aria-hidden="true" />
											</Button>
										</span>
									</TableCell>
								) : null}
							</TableRow>
						))}
					</TableBody>
					<TotalsFooter invoice={invoice} actions={editable} />
				</Table>
			)}
		</Card>
	);
};
```

Replace D3's `InvoiceDetailPage` with:

```tsx
type LineTarget = { open: boolean; line: InvoiceLine | null };

export const InvoiceDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const { handshake } = useConnection();
	const detail = useInvoice(client, id);
	const finalize = useFinalizeInvoice(client, id);
	const backToList = useBackToList();
	const [editing, setEditing] = useState(false);
	// Each keeps its line while closing, so the exit never shows another title.
	const [lineSheet, setLineSheet] = useState<LineTarget>({
		open: false,
		line: null,
	});
	const [removing, setRemoving] = useState<LineTarget>({
		open: false,
		line: null,
	});
	const [finalAction, setFinalAction] = useState<{
		open: boolean;
		action: FinalAction;
	}>({ open: false, action: "void" });

	const back = (
		<Link
			to="/invoices"
			search={initialInvoicesSearch}
			className="domain-detail__back"
			onClick={backToList}
		>
			<ArrowLeft size={14} aria-hidden="true" />
			Invoices
		</Link>
	);

	if (detail.error !== null) {
		return (
			<div className="domain-detail">
				{back}
				<DomainErrorPanel
					error={detail.error}
					onRetry={() => {
						void detail.refetch();
					}}
				/>
			</div>
		);
	}

	if (detail.data === undefined) {
		return (
			<div className="domain-detail" aria-busy="true">
				{back}
				<div className="domain-detail__heading">
					<Skeleton className="domain-line domain-line--title" />
					<Skeleton className="domain-line domain-line--id" />
				</div>
				<Skeleton className="domain-detail__skeleton" />
			</div>
		);
	}

	const { invoice, lines, paymentIntents, timeline } = detail.data;
	const offers = invoiceActionsFor(invoice.status, lines.length);
	const offer = (action: InvoiceAction) =>
		offers.find((entry) => entry.action === action);
	const edit = offer("edit");
	const addLine = offer("add_line");
	const finalizeOffer = offer("finalize");
	const voidOffer = offer("void");
	const uncollectible = offer("mark_uncollectible");
	const writeLabel = (action: string, reason: string | null = null): string => {
		if (handshake.readOnly) {
			return `${action} — unavailable, this connector is read-only`;
		}
		return reason === null ? action : `${action} — ${reason}`;
	};

	const runFinalize = (): void => {
		finalize.mutate(undefined, {
			onSuccess: (saved) =>
				toast({ title: "Invoice finalized", description: saved.number }),
		});
	};

	return (
		<div className="domain-detail">
			{back}

			<div className="domain-detail__heading">
				<div className="domain-detail__head">
					<h1 className="domain-detail__title" translate="no">
						{invoice.number}
					</h1>
					<div className="domain-detail__actions">
						{edit === undefined ? null : (
							<Button
								variant="outline"
								size="sm"
								disabled={handshake.readOnly}
								focusableWhenDisabled
								aria-label={writeLabel("Edit")}
								onClick={() => setEditing(true)}
							>
								<Pencil size={13} aria-hidden="true" data-icon="inline-start" />
								Edit
							</Button>
						)}
						{voidOffer === undefined ? null : (
							<Button
								variant="outline"
								size="sm"
								disabled={handshake.readOnly}
								focusableWhenDisabled
								aria-label={writeLabel("Void")}
								onClick={() => setFinalAction({ open: true, action: "void" })}
							>
								Void
							</Button>
						)}
						{uncollectible === undefined ? null : (
							<Button
								variant="outline"
								size="sm"
								disabled={handshake.readOnly}
								focusableWhenDisabled
								aria-label={writeLabel("Mark uncollectible")}
								onClick={() =>
									setFinalAction({ open: true, action: "mark_uncollectible" })
								}
							>
								Mark uncollectible
							</Button>
						)}
						{finalizeOffer === undefined ? null : (
							<Button
								size="sm"
								disabled={
									handshake.readOnly ||
									finalizeOffer.disabledReason !== null ||
									finalize.isPending
								}
								focusableWhenDisabled
								aria-busy={finalize.isPending}
								aria-label={writeLabel(
									"Finalize",
									finalizeOffer.disabledReason,
								)}
								title={
									finalizeOffer.disabledReason === null
										? undefined
										: writeLabel("Finalize", finalizeOffer.disabledReason)
								}
								onClick={runFinalize}
							>
								{finalize.isPending ? (
									<LoaderCircle
										className="domain-spin"
										aria-hidden="true"
										data-icon="inline-start"
									/>
								) : null}
								Finalize
							</Button>
						)}
					</div>
				</div>
				<div className="domain-detail__meta">
					<InvoiceStatusBadge status={invoice.status} />
					<IdChip id={invoice.id} label="Copy invoice id" />
					<span
						className="domain-detail__stamp"
						title={invoice.createdAt}
					>{`Created ${formatDate(invoice.createdAt)}`}</span>
				</div>
			</div>

			<Card className="domain-card">
				<h2 className="domain-card__title">Invoice</h2>
				<InvoiceFields invoice={invoice} />
			</Card>

			<LinesCard
				invoice={invoice}
				lines={lines}
				editable={addLine !== undefined}
				readOnly={handshake.readOnly}
				onAdd={() => setLineSheet({ open: true, line: null })}
				onEdit={(line) => setLineSheet({ open: true, line })}
				onRemove={(line) => setRemoving({ open: true, line })}
			/>
			<PaymentIntentsCard intents={paymentIntents} />
			<TimelineCard events={timeline} />

			<InvoiceEditSheet
				invoice={invoice}
				open={editing}
				onOpenChange={setEditing}
			/>
			<InvoiceLineSheet
				invoice={invoice}
				line={lineSheet.line}
				open={lineSheet.open}
				onOpenChange={(open) =>
					setLineSheet((current) => ({ ...current, open }))
				}
			/>
			{removing.line === null ? null : (
				<InvoiceLineRemoveDialog
					invoice={invoice}
					line={removing.line}
					open={removing.open}
					onOpenChange={(open) =>
						setRemoving((current) => ({ ...current, open }))
					}
				/>
			)}
			<InvoiceFinalActionDialog
				invoice={invoice}
				action={finalAction.action}
				open={finalAction.open}
				onOpenChange={(open) =>
					setFinalAction((current) => ({ ...current, open }))
				}
			/>
		</div>
	);
};
```

- [ ] **Step 4: The create button on the list** (`packages/studio/ui/src/routes/invoices/list.tsx`)

Imports: add `Plus` to the lucide import; change `import { useMemo, useRef } from "react";` to `import { useMemo, useRef, useState } from "react";`; add `import { useConnection } from "../../shell/connection";` and `import { InvoiceCreateSheet } from "./write";`.

After `const client = useDomainClient();` add:

```tsx
const { handshake } = useConnection();
const [creating, setCreating] = useState(false);
```

After the Refresh `<Button …>` inside `domain-list__tools` add (the other lists' verb-first "Create …" button; the sheet it opens is titled "New invoice"):

```tsx
<Button
	className="domain-list__new"
	disabled={handshake.readOnly}
	// Disabled, never hidden, with the reason where a screen reader
	// finds it.
	aria-label={
		handshake.readOnly
			? "Create invoice — unavailable, this connector is read-only"
			: "Create invoice"
	}
	onClick={() => setCreating(true)}
>
	<Plus size={14} aria-hidden="true" data-icon="inline-start" />
	Create invoice
</Button>
```

Before the component's last closing `</div>` add:

```tsx
<InvoiceCreateSheet open={creating} onOpenChange={setCreating} />
```

- [ ] **Step 5: Tests, types, lint**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests` → PASS.
Run: `bunx tsc -p packages/studio/ui/tsconfig.json --noEmit` → exit 0. `bunx oxlint packages/studio` → exit 0.

- [ ] **Step 6: Browser pass, every write probed server-side**

Follow **Browser pass setup** (read-write connector: the handshake must report writes allowed; the list's `Create invoice` button is enabled). Tab `invoices-d4`, 1440×900; reuse D3's `measure()`. `<uuid>` below is the new invoice's id without `in_`. After each write, read the footer with `measure().lines[0].foot` and run the probe.

1. **Create, validation first.** `Create invoice` → submit empty → `document.activeElement.name === "customer"` and the text `Choose a customer` is visible. Pick INV-1004's customer. Choose `Send invoice` → `document.querySelectorAll('[name="daysUntilDue"]').length === 1`, value `30`; choose `Charge automatically` → `0`; back to `Send invoice`. Clear the days box and type `1x4` → the box reads `14` (the letter never lands). Description `Studio pass`. `Create invoice` → toast `Draft invoice created`, URL `/invoices/in_…`, heading shows the new number, the Lines card reads `No lines yet. A draft needs at least one line before it can be finalized.`, and Finalize is disabled with accessible name and `title` `Finalize — add a line first`.
   Probe: `select status, collection_method, round(extract(epoch from (due_date - created_at)) / 86400), description from invoices where id = '<uuid>'` → `DRAFT|SEND_INVOICE|14|Studio pass`.
2. **Priced line.** `Add line`; type `Hardware` in `Product whose price the line bills`, choose `Hardware Reader`, choose its `KES 8,500.00` radio → Description `Hardware Reader`, Unit amount `8500`, status text `VAT 16% from Hardware Reader, added when the line is saved.`, and `Linked to Hardware Reader · KES 8,500.00 · …`. Type `2x` into Quantity after clearing it → reads `2`. `Add line` → toast `Line added`; footer `Subtotal KES 17,000.00`, `VAT KES 2,720.00`, `Total KES 19,720.00`, `Amount due KES 19,720.00`.
   Probe: `select description, quantity, unit_amount, amount, tax_amount, price_id is not null from invoice_line_items where invoice_id = '<uuid>' order by id` → `Hardware Reader|2|850000|1700000|272000|t`; `select subtotal, tax, total, amount_due from invoices where id = '<uuid>'` → `1700000|272000|1972000|1972000`.
3. **Free-text line.** `Add line`, leave the price empty → status text `Free-text line: no VAT is added.`; Description `Setup fee`, Quantity `1`, Unit amount `1,500.50` → footer `Subtotal KES 18,500.50`, `VAT KES 2,720.00`, `Total KES 21,220.50`. A Unit amount of `12.345` first shows `Enter an amount with at most two decimals, like 1,500.50` with focus on that box.
4. **Edit and unlink.** Row action `Edit "Hardware Reader"` → Quantity `3` → `Save line` → `Subtotal KES 27,000.50`, `VAT KES 4,080.00`, `Total KES 31,080.50`. Edit it again, `Unlink price` → status text `Free-text line: no VAT is added.` → `Save line` → that row's VAT `KES 0.00`, footer `VAT KES 0.00`, `Total KES 27,000.50`. Probe: the Hardware Reader row now `…|3|850000|2550000|0|f`.
5. **Remove.** `Remove "Setup fee"` → dialog title `Remove this line?`, body `Removes "Setup fee" from <number> and recalculates its totals.`; on open `document.activeElement` is the `Cancel` button (record it if not). `Remove line` → `Subtotal KES 25,500.00`, `Total KES 25,500.00`; probe: one line row left.
6. **Edit the invoice.** `Edit` → switch to `Charge automatically` → days box gone; back to `Send invoice` → it reads `14` again; set `21` → `Save changes` → toast `Invoice updated`; probe the rounded day count → `21`. Leaving it `Send invoice` keeps Finalize from queueing an automatic charge.
7. **Finalize.** Header actions before, left to right: `Edit`, `Void`, `Finalize` (only Finalize filled: its computed `background-color` differs from the other two). `Finalize` → toast `Invoice finalized`, badge `Open`, header actions exactly `Void`, `Mark uncollectible`; no `Add line`, and `document.querySelectorAll('[aria-label^="Edit \\""]').length === 0`. Probe: `select status, finalized_at is not null from invoices where id = '<uuid>'` → `OPEN|t`; `select type from events where object_id = '<uuid>' order by created_at` lists `invoice.created`, the `invoice_item.*` rows and `invoice.finalized` (record the list verbatim).
8. **Mark uncollectible.** Dialog title `Mark this invoice uncollectible?`, body `Marking <number> uncollectible is final: it records that its amount due won't be collected. Nothing is charged or refunded.` → `Mark uncollectible` → badge `Uncollectible`, no header actions; probe `UNCOLLECTIBLE`.
9. **Void a draft.** On INV-1012: `Void` → title `Void this invoice?`, body `Voiding INV-1012 is final: it can't be edited, finalized or paid afterwards. Nothing is charged or refunded.` → `Void invoice` → badge `Void`; probe `select status from invoices where number = 'INV-1012'` → `VOID`.
10. **Stale edit sheet reloads.** Tab `invoices-d4` on INV-1004 opens `Edit` and types a new description. A second tab `invoices-d4-b` (same pairing URL) opens INV-1004 and voids it. Back in the first tab, `Save changes` → a toast titled `This invoice is no longer a draft` or `The invoice's status changed` (record which), no `[role="dialog"]` left open, the badge reads `Void` and the header has no actions, all without a manual reload.
11. **Keyboard only, then geometry.** From the list, using only the keyboard: Tab to `Create invoice`, Enter; Tab through Customer, Collection method, Description, Cancel, Create invoice in that order (Days until due sits between method and description when shown); Escape on the dirty sheet opens `Discard your changes?` and `Keep editing` returns focus inside the sheet. Create a Send invoice draft (days `7`) and give it one free-text line `Keyboard check`, quantity `1`, unit `100`. On its page: header action buttons' vertical centers within 1px; each row action button ≥ 24×24. At `tab.emulate({ viewport: { width: 360, height: 640 } })` open `Add line`: the footer's `Add line` button bottom ≤ `innerHeight`, `pageOverflow <= 0`, and `.customer-sheet__body` scrolls (`scrollHeight > clientHeight`) while the footer stays put. Close it.
12. **Stale line sheet reloads.** Tab `invoices-d4` opens `Edit "Keyboard check"` on that draft and changes the quantity to `2`; tab `invoices-d4-b` voids the same draft; tab `invoices-d4` presses `Save line` → the sheet closes without the discard guard, the badge reads `Void`, the row actions are gone. Probe: the line still has quantity `1`.
13. **Both themes** (take these while the surfaces are open: the line sheet during item 2, the Void dialog during item 9). Measure contrast as in D3 for the VAT status text, a radio label, the dialog body and the destructive button's label. Every ratio ≥ 4.5 in light and dark; record them.
14. Restore the fixture (`bun run seed`) and stop both services.

- [ ] **Step 7: Commit**

```bash
bunx oxfmt packages/studio/ui/src/components/catalog-pickers.tsx packages/studio/ui/src/routes/invoices/write.tsx packages/studio/ui/src/routes/invoices/detail.tsx packages/studio/ui/src/routes/invoices/list.tsx
git add packages/studio/ui/src/components/catalog-pickers.tsx packages/studio/ui/src/routes/invoices/write.tsx packages/studio/ui/src/routes/invoices/detail.tsx packages/studio/ui/src/routes/invoices/list.tsx
git commit -m "feat(studio): create, edit and close invoices from studio" -m "Developers can draft an invoice, add priced or free-text lines, finalize it, and void it or mark it uncollectible without touching the API. Nothing here charges a customer; Pay stays out of Studio because it sends an M-Pesa push."
```

---

### Task D5: Gate — read-only pass, widths, review, as-built

**Files:**

- Modify: `docs/superpowers/specs/2026-09-26-studio-invoices-phase5-design.md:3` (Status) and append `## As built (pages)`
- Modify: `docs/superpowers/specs/2026-09-08-senly-studio-design.md:1380-1384` (the Phases 5-6 sentence)

- [ ] **Step 1: Full checks**

Run, each must pass or exit 0:

```bash
cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests && cd ../..
bunx tsc -p packages/studio/tsconfig.json --noEmit
bunx tsc -p packages/studio/tsconfig.tests.json --noEmit
bunx tsc -p packages/studio/ui/tsconfig.json --noEmit
bunx oxlint packages/studio
```

- [ ] **Step 2: Read-only pass**

Browser pass setup, with the connector started with `--read-only` appended. Tab `invoices-d5-ro`. Measure `isEnabled` and the accessible name of every write control; each must be disabled and named exactly:

- List: `Create invoice — unavailable, this connector is read-only`.
- INV-1004: `Edit — unavailable, this connector is read-only`, `Void — unavailable, this connector is read-only`, `Finalize — unavailable, this connector is read-only`, `Add line — unavailable, this connector is read-only`, `Edit "Hardware Reader" — unavailable, this connector is read-only`, `Remove "Hardware Reader" — unavailable, this connector is read-only`.
- INV-1003: `Void — unavailable, this connector is read-only`, `Mark uncollectible — unavailable, this connector is read-only`.
- INV-1001 (Paid): no write control at all.

Probe that nothing was written: `select count(*) from events where created_at > now() - interval '10 minutes'` is the same before and after the pass.

- [ ] **Step 3: Widths and themes**

Read-write connector again. For the list and INV-1004, at widths 320, 768, 1024 and 1440 (height 900), in light and dark: `pageOverflow <= 0` (D3's `measure()`), the list toolbar controls keep their size and wrap (every `toolMids` group within 1px), no text clips (`scrollWidth <= clientWidth` on `.domain-detail__title` and every `.domain-field__value`). 768 px stands in for 1440 at 200% zoom. Record a 4 × 2 table of `pageOverflow` values per page.

- [ ] **Step 4: Review**

Dispatch a `reviewer` agent (not the author of any D task) on the branch diff against `origin/dev`, with the spec and `rule://interface-craft`. Fix each finding at its cause in the file that owns it, rerun Step 1, and commit each fix separately with its own conventional message.

- [ ] **Step 5: As-built docs**

In `docs/superpowers/specs/2026-09-26-studio-invoices-phase5-design.md` change line 3 to `**Status:** Implemented (<merge date>)` once PRs A-C have merged, and append:

```markdown
#### As-built block for the spec (pages): the executor rewrites it to match what actually shipped

Shipped as designed — the Invoices list and detail, the new, edit and line
sheets, Finalize, Void and Mark uncollectible — with these deviations, the
code winning over the plan:

- **The lane copy shipped with the lane.** The five invoice entries in
  `LANE_COPY` (`packages/studio/ui/src/lib/domain-errors.ts`) landed in
  PR C, because `LANE_COPY` is exhaustive over `DomainErrorCode` and the
  UI type-check runs in C's CI.
- **A stale write reloads the page.** `isStaleInvoiceWrite` treats
  `invoice_not_draft`, `invoice_status_changed` and `unknown_invoice_line`
  as "the invoice moved on": every invoice mutation hook
  (`packages/studio/ui/src/lib/queries.ts`) then invalidates the lane root
  and the open sheet or dialog closes without the discard guard.
- **Actions carry their reason.** `invoiceActionsFor(status, lineCount)`
  (`packages/studio/ui/src/routes/invoices/actions.ts`) returns
  `{ action, disabledReason }[]`; an empty draft's Finalize is disabled and
  named `Finalize — add a line first`.
- **Two single-choice pickers.** `CustomerSelect` (the new-invoice sheet and
  the list's customer filter) and `LinePricePicker` (the line sheet) sit
  beside the discount pickers in
  `packages/studio/ui/src/components/catalog-pickers.tsx`. The line picker
  lists only active prices with one unit amount; tiered and volume prices
  have none to fill the box with.
- **The list's button reads "Create invoice"** like the other lists' verb-first
  buttons; the sheet it opens is titled "New invoice".
```

Add one bullet per further deviation the review or the browser passes forced, each naming its file.

In `docs/superpowers/specs/2026-09-08-senly-studio-design.md`, replace lines 1380-1384 (from `**Phases 5-6** — the billing and jobs pages — are not built;` through `subscriptions, checkout, usage and benefits get their own specs.`) with:

```markdown
**Phase 5** has started: Invoices shipped — list, detail, draft authoring
and the status actions that move no money — as designed in
`docs/superpowers/specs/2026-09-26-studio-invoices-phase5-design.md`;
subscriptions, checkout, usage and benefits get their own specs and stay
disabled nav entries carrying their phase number, as does **Phase 6**, the
jobs page.
```

- [ ] **Step 6: Commit the docs**

```bash
bunx oxfmt docs/superpowers/specs/2026-09-26-studio-invoices-phase5-design.md docs/superpowers/specs/2026-09-08-senly-studio-design.md
git add docs/superpowers/specs/2026-09-26-studio-invoices-phase5-design.md docs/superpowers/specs/2026-09-08-senly-studio-design.md
git commit -m "docs(studio): record the invoice pages as built" -m "The design spec and the roadmap now say what shipped and where it differs from the design."
```

- [ ] **Step 7 (Main):** push `feat/studio-invoices-pages`, open the PR to `dev`, wait for green CI, merge.

---
