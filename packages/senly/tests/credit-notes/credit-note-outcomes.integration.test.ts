import type { ErrorContext } from "@senly/errors";
import {
	CollectionMethod,
	CreditNoteOutcome,
	CreditNoteReason,
	CreditNoteStatus,
	Currency,
	InvoiceStatus,
	Product,
	RefundStatus,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const PHONE_PREFIX = "+2547080";

type ErrorBody = {
	error: { code: string; message: string; context?: ErrorContext };
};
type CreditNoteBody = {
	invoice_id: string;
	outcome: CreditNoteOutcome;
	amount?: number;
	reason?: CreditNoteReason;
	lines?: Array<{ invoice_item_id: string; amount: number }>;
};
type Line = { id: string; amount: number; tax_amount: number };
type Invoice = {
	id: string;
	status: string;
	total: number;
	tax: number;
	amount_due: number;
	amount_paid: number;
	amount_credited: number;
	lines: Line[];
};
type CreditNote = {
	id: string;
	status: string;
	outcome: string;
	amount: number;
	tax: number;
	refund_id: string | null;
	lines: { invoice_item_id: string; amount: number; tax: number }[];
};

describe.skipIf(skip !== null)(
	"credit notes: each outcome and each refusal (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		let customerId: string;
		let methodId: string;
		let customerCount = 0;
		let seq = 0;

		let clockId: string;

		beforeAll(async () => {
			app = await createTestClockApp();
			clockId = (await app.clock("credit notes")).id;
		}, 120_000);

		beforeEach(async () => {
			customerCount += 1;
			const customer = await app.customer(
				clockId,
				`${PHONE_PREFIX}${String(10_000 + customerCount)}`,
			);
			customerId = customer.id;
			const method = await app.request<{ id: string }>(
				"POST",
				"/payment_methods",
				{
					customer_id: customer.id,
					phone_number: customer.phone_number,
					provider: "mobile",
				},
			);
			expect(method.status, JSON.stringify(method.json)).toBe(201);
			methodId = method.json.id;
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const priceWithVat = async (unitAmount: number) => {
			seq += 1;
			const product = await app.request<{ id: string }>("POST", "/products", {
				name: `Credit note product ${seq}-${crypto.randomUUID().slice(0, 8)}`,
				type: Product.SERVICE,
				tax: 16,
			});
			const price = await app.request<{ id: string }>("POST", "/prices", {
				product_id: product.json.id,
				unit_amount: unitAmount,
				currency: Currency.KES,
				type: "ONE_TIME",
			});
			expect(price.status, JSON.stringify(price.json)).toBeLessThan(300);
			return price.json.id;
		};

		const draftInvoice = async (unitAmounts: number[]) => {
			const draft = await app.request<{ id: string }>("POST", "/invoices", {
				customer_id: customerId,
				currency: Currency.KES,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			expect([200, 201], JSON.stringify(draft.json)).toContain(draft.status);
			for (const unitAmount of unitAmounts) {
				const priceId = await priceWithVat(unitAmount);
				const line = await app.request("POST", "/invoice_line_items", {
					invoice_id: draft.json.id,
					price_id: priceId,
					description: `Item ${unitAmount}`,
					quantity: 1,
					unit_amount: unitAmount,
					currency: Currency.KES,
				});
				expect(line.status, JSON.stringify(line.json)).toBe(201);
			}
			return draft.json.id;
		};

		const readInvoice = async (id: string) =>
			(await app.request<Invoice>("GET", `/invoices/${id}`)).json;

		const openInvoice = async (unitAmounts: number[]) => {
			const id = await draftInvoice(unitAmounts);
			const open = await app.request<Invoice>(
				"POST",
				`/invoices/${id}/finalize`,
				{ auto_advance: false },
			);
			expect(open.status, JSON.stringify(open.json)).toBe(200);
			expect(open.json.status).toBe(InvoiceStatus.OPEN);
			return readInvoice(id);
		};

		const paidInvoice = async (unitAmounts: number[]) => {
			const open = await openInvoice(unitAmounts);
			const paid = await app.request("POST", `/invoices/${open.id}/pay`, {
				payment_method_id: methodId,
			});
			expect(paid.status, JSON.stringify(paid.json)).toBe(200);
			return app.waitFor(
				() => readInvoice(open.id),
				(invoice) => invoice.status === InvoiceStatus.PAID,
			);
		};

		const credit = (body: CreditNoteBody) =>
			app.request<CreditNote & ErrorBody>("POST", "/credit_notes", body);

		const creditNoteCount = async () =>
			(
				await app.database.pool.query<{ n: number }>(
					"select count(*)::int as n from credit_notes",
				)
			).rows[0]!.n;

		const balanceRows = async (invoiceId: string) =>
			(
				await app.database.pool.query<{
					type: string;
					amount: number;
					ending_balance: number;
					metadata: { credit_note_id?: string } | null;
				}>(
					`select type, amount::int, ending_balance::int, metadata
					   from customer_balance_transactions where invoice_id = $1`,
					[stripPrefix(invoiceId)],
				)
			).rows;

		test("REDUCE_AMOUNT_DUE on an open invoice lowers amount_due by the credit and records its VAT share", async () => {
			const open = await openInvoice([10_000]);
			expect(open).toMatchObject({
				total: 11_600,
				tax: 1_600,
				amount_due: 11_600,
			});

			const first = await credit({
				invoice_id: open.id,
				amount: 5_800,
				outcome: CreditNoteOutcome.REDUCE_AMOUNT_DUE,
				reason: CreditNoteReason.ORDER_CHANGE,
			});

			expect(first.status, JSON.stringify(first.json)).toBe(201);
			expect(first.json).toMatchObject({
				status: CreditNoteStatus.ISSUED,
				outcome: CreditNoteOutcome.REDUCE_AMOUNT_DUE,
				amount: 5_800,
				tax: 800,
				refund_id: null,
			});
			expect(await readInvoice(open.id)).toMatchObject({
				status: InvoiceStatus.OPEN,
				amount_due: 5_800,
				amount_credited: 5_800,
				amount_paid: 0,
			});

			const second = await credit({
				invoice_id: open.id,
				amount: 5_800,
				outcome: CreditNoteOutcome.REDUCE_AMOUNT_DUE,
			});

			expect(second.status, JSON.stringify(second.json)).toBe(201);
			expect(first.json.tax + second.json.tax).toBe(open.tax);
			expect(await readInvoice(open.id)).toMatchObject({
				status: InvoiceStatus.PAID,
				amount_due: 0,
				amount_credited: 11_600,
			});
			expect(await app.ledgerBalanced()).toBe(true);
		}, 120_000);

		test("REFUND on a paid invoice creates a PENDING refund of the M-PESA payment and records the VAT share", async () => {
			const paid = await paidInvoice([10_000]);
			expect(paid).toMatchObject({ total: 11_600, amount_paid: 11_600 });

			const note = await credit({
				invoice_id: paid.id,
				amount: 5_800,
				outcome: CreditNoteOutcome.REFUND,
				reason: CreditNoteReason.PRODUCT_UNSATISFACTORY,
			});

			expect(note.status, JSON.stringify(note.json)).toBe(201);
			expect(note.json).toMatchObject({
				status: CreditNoteStatus.ISSUED,
				outcome: CreditNoteOutcome.REFUND,
				amount: 5_800,
				tax: 800,
			});
			expect(note.json.refund_id).not.toBeNull();
			const created = (await app.events("refund.created")).filter(
				(event) =>
					stripPrefix(event.object_id ?? "") ===
					stripPrefix(note.json.refund_id!),
			);
			expect(created).toHaveLength(1);
			expect(created[0]!.data).toMatchObject({
				refund: {
					id: note.json.refund_id,
					amount: 5_800,
					status: RefundStatus.PENDING,
				},
			});
			const { rows } = await app.database.pool.query<{
				amount: number;
				payment_intent_id: string;
			}>("select amount::int, payment_intent_id from refunds where id = $1", [
				stripPrefix(note.json.refund_id!),
			]);
			expect(rows).toHaveLength(1);
			expect(rows[0]!.amount).toBe(5_800);
			expect(await balanceRows(paid.id)).toEqual([]);
			const after = await readInvoice(paid.id);
			expect(after.status).toBe(InvoiceStatus.PAID);
			expect(after.amount_due).toBe(0);
		}, 120_000);

		test("CUSTOMER_BALANCE on a paid invoice writes a CREDIT_NOTE balance transaction and records the VAT share", async () => {
			const paid = await paidInvoice([10_000]);

			const note = await credit({
				invoice_id: paid.id,
				amount: 5_800,
				outcome: CreditNoteOutcome.CUSTOMER_BALANCE,
			});

			expect(note.status, JSON.stringify(note.json)).toBe(201);
			expect(note.json).toMatchObject({
				outcome: CreditNoteOutcome.CUSTOMER_BALANCE,
				amount: 5_800,
				tax: 800,
				refund_id: null,
			});
			const rows = await balanceRows(paid.id);
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({
				type: "CREDIT_NOTE",
				amount: 5_800,
				metadata: { credit_note_id: note.json.id },
			});
			expect(await app.ledgerBalanced()).toBe(true);
		}, 120_000);

		test("a credit by line sets tax on each line and the VAT of all credit notes never passes the invoice VAT", async () => {
			const open = await openInvoice([10_000, 5_000]);
			expect(open).toMatchObject({ total: 17_400, tax: 2_400 });
			const [large, small] = open.lines
				.slice()
				.sort((a, b) => b.amount - a.amount);
			if (!large || !small) {
				throw new Error("Expected two invoice lines");
			}

			const both = await credit({
				invoice_id: open.id,
				lines: [
					{ invoice_item_id: large.id, amount: 5_800 },
					{ invoice_item_id: small.id, amount: 5_800 },
				],
				outcome: CreditNoteOutcome.REDUCE_AMOUNT_DUE,
			});

			expect(both.status, JSON.stringify(both.json)).toBe(201);
			expect(both.json.amount).toBe(11_600);
			expect(both.json.tax).toBe(1_600);
			expect(
				both.json.lines
					.map((line) => ({
						item: line.invoice_item_id,
						amount: line.amount,
						tax: line.tax,
					}))
					.sort((a, b) => b.amount - a.amount || a.item.localeCompare(b.item)),
			).toEqual(
				[
					{ item: large.id, amount: 5_800, tax: 800 },
					{ item: small.id, amount: 5_800, tax: 800 },
				].sort((a, b) => a.item.localeCompare(b.item)),
			);

			const over = await credit({
				invoice_id: open.id,
				lines: [{ invoice_item_id: large.id, amount: 5_900 }],
				outcome: CreditNoteOutcome.REDUCE_AMOUNT_DUE,
			});
			expect(over.status, JSON.stringify(over.json)).toBe(409);
			expect(over.json.error.code).toBe("CREDIT_NOTE_AMOUNT_EXCEEDS_INVOICE");

			const rest = await credit({
				invoice_id: open.id,
				lines: [{ invoice_item_id: large.id, amount: 5_800 }],
				outcome: CreditNoteOutcome.REDUCE_AMOUNT_DUE,
			});

			expect(rest.status, JSON.stringify(rest.json)).toBe(201);
			expect(rest.json.lines).toEqual([
				expect.objectContaining({ invoice_item_id: large.id, tax: 800 }),
			]);
			expect(both.json.tax + rest.json.tax).toBe(open.tax);
		}, 120_000);

		test("a credit cannot leave a balance the merchant cannot collect", async () => {
			const open = await openInvoice([10_000]);
			const before = await creditNoteCount();
			const refused = await credit({
				invoice_id: open.id,
				amount: 50,
				outcome: CreditNoteOutcome.REDUCE_AMOUNT_DUE,
			});

			expect(refused.status, JSON.stringify(refused.json)).toBe(400);
			expect(refused.json.error.code).toBe("INVALID_AMOUNT");
			expect(await creditNoteCount()).toBe(before);
			expect(await readInvoice(open.id)).toMatchObject({
				status: InvoiceStatus.OPEN,
				amount_due: open.amount_due,
				amount_credited: 0,
			});
		}, 120_000);

		test("credits that do not divide the VAT evenly still sum to exactly the invoice VAT", async () => {
			const open = await openInvoice([10_000]);
			const [line] = open.lines;
			if (!line) {
				throw new Error("Expected one invoice line");
			}
			const notes: CreditNote[] = [];

			for (const amount of [3_900, 3_900, 3_800]) {
				const note = await credit({
					invoice_id: open.id,
					lines: [{ invoice_item_id: line.id, amount }],
					outcome: CreditNoteOutcome.REDUCE_AMOUNT_DUE,
				});
				expect(note.status, JSON.stringify(note.json)).toBe(201);
				notes.push(note.json);
				expect(note.json.lines[0]!.tax).toBe(note.json.tax);
				const running = notes.reduce((sum, entry) => sum + entry.tax, 0);
				expect(running).toBeLessThanOrEqual(open.tax);
			}

			expect(notes.reduce((sum, entry) => sum + entry.tax, 0)).toBe(open.tax);
			expect(await readInvoice(open.id)).toMatchObject({
				status: InvoiceStatus.PAID,
				amount_due: 0,
				amount_credited: 11_600,
			});
		}, 120_000);

		test("a request without an Idempotency-Key gets IDEMPOTENCY_KEY_REQUIRED and creates nothing", async () => {
			const open = await openInvoice([10_000]);
			const before = await creditNoteCount();

			const refused = await app.request<ErrorBody>(
				"POST",
				"/credit_notes",
				{
					invoice_id: open.id,
					amount: 1_000,
					outcome: CreditNoteOutcome.REDUCE_AMOUNT_DUE,
				},
				null,
			);

			expect(refused.status, JSON.stringify(refused.json)).toBe(400);
			expect(refused.json.error.code).toBe("IDEMPOTENCY_KEY_REQUIRED");
			expect(await creditNoteCount()).toBe(before);
			expect((await readInvoice(open.id)).amount_due).toBe(11_600);
		}, 120_000);

		test("an outcome that does not fit the invoice status gets CREDIT_NOTE_OUTCOME_NOT_ALLOWED", async () => {
			const open = await openInvoice([10_000]);
			const paid = await paidInvoice([10_000]);
			const before = await creditNoteCount();

			const refusals = [
				{
					invoice: open,
					outcome: CreditNoteOutcome.REFUND,
					status: InvoiceStatus.OPEN,
				},
				{
					invoice: open,
					outcome: CreditNoteOutcome.CUSTOMER_BALANCE,
					status: InvoiceStatus.OPEN,
				},
				{
					invoice: paid,
					outcome: CreditNoteOutcome.REDUCE_AMOUNT_DUE,
					status: InvoiceStatus.PAID,
				},
			];
			for (const { invoice, outcome, status } of refusals) {
				const refused = await credit({
					invoice_id: invoice.id,
					amount: 1_000,
					outcome,
				});

				expect(refused.status, JSON.stringify(refused.json)).toBe(409);
				expect(refused.json.error).toMatchObject({
					code: "CREDIT_NOTE_OUTCOME_NOT_ALLOWED",
					context: { invoice_status: status, outcome },
				});
			}

			expect(await creditNoteCount()).toBe(before);
			expect((await readInvoice(open.id)).amount_due).toBe(11_600);
			expect((await readInvoice(paid.id)).amount_paid).toBe(11_600);
		}, 120_000);

		test("a line that is not on the invoice gets CREDIT_NOTE_LINE_NOT_FOUND", async () => {
			const open = await openInvoice([10_000]);
			const other = await openInvoice([10_000]);
			const before = await creditNoteCount();

			const refused = await credit({
				invoice_id: open.id,
				lines: [{ invoice_item_id: other.lines[0]!.id, amount: 1_000 }],
				outcome: CreditNoteOutcome.REDUCE_AMOUNT_DUE,
			});

			expect(refused.status, JSON.stringify(refused.json)).toBe(409);
			expect(refused.json.error.code).toBe("CREDIT_NOTE_LINE_NOT_FOUND");
			expect(refused.json.error.message).toContain(other.lines[0]!.id);
			expect(await creditNoteCount()).toBe(before);
			expect((await readInvoice(open.id)).amount_due).toBe(11_600);
		}, 120_000);

		test("a draft invoice and a void invoice get CREDIT_NOTE_INVOICE_NOT_CREDITABLE", async () => {
			const draftId = await draftInvoice([10_000]);
			const toVoid = await openInvoice([10_000]);
			const voided = await app.request(
				"POST",
				`/invoices/${toVoid.id}/void`,
				{},
			);
			expect(voided.status, JSON.stringify(voided.json)).toBe(200);
			const before = await creditNoteCount();

			const cases = [
				{ id: draftId, status: InvoiceStatus.DRAFT },
				{ id: toVoid.id, status: InvoiceStatus.VOID },
			];
			for (const { id, status } of cases) {
				const refused = await credit({
					invoice_id: id,
					amount: 1_000,
					outcome: CreditNoteOutcome.REDUCE_AMOUNT_DUE,
				});

				expect(refused.status, JSON.stringify(refused.json)).toBe(409);
				expect(refused.json.error).toMatchObject({
					code: "CREDIT_NOTE_INVOICE_NOT_CREDITABLE",
					context: { invoice_status: status },
				});
			}

			expect(await creditNoteCount()).toBe(before);
		}, 120_000);
	},
);
