import type { ErrorContext } from "@senly/errors";
import {
	BillingInterval,
	CollectionMethod,
	CreditNoteOutcome,
	Currency,
	InvoiceStatus,
	Price,
	Product,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const PHONE_PREFIX = "+2547090";
const PRO_AMOUNT = 150_000;
const PRO_TOTAL = 174_000;
const PRO_TAX = 24_000;

type ErrorBody = {
	error: { code: string; message: string; context?: ErrorContext };
};
type CreditNoteBody = {
	invoice_id: string;
	outcome: CreditNoteOutcome;
	amount?: number;
	lines?: { invoice_item_id: string; amount: number }[];
};
type Line = {
	id: string;
	description: string;
	amount: number;
	tax_amount: number;
};
type Invoice = {
	id: string;
	status: string;
	total: number;
	tax: number;
	amount_due: number;
	amount_paid: number;
	amount_credited: number;
	payment_intent_id: string | null;
	lines: Line[];
};
type CreditNote = {
	id: string;
	status: string;
	amount: number;
	tax: number;
	refund_id: string | null;
};
type Refund = { id: string; status: string; amount: number };

describe.skipIf(skip !== null)(
	"credit notes and refunds never return more than was paid (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		let customerId: string;
		let methodId: string;
		let clockId: string;
		let customerCount = 0;
		let seq = 0;

		beforeAll(async () => {
			stubDarajaCollectEnv();
			vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
			app = await createTestClockApp();
			clockId = (await app.clock("credit limits")).id;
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
			vi.unstubAllEnvs();
			await app?.teardown();
		}, 120_000);

		const proPrice = async (unitAmount: number) => {
			seq += 1;
			const product = await app.request<{ id: string }>("POST", "/products", {
				name: `Pro ${seq}-${crypto.randomUUID().slice(0, 8)}`,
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

		const readInvoice = async (id: string) =>
			(await app.request<Invoice>("GET", `/invoices/${id}`)).json;

		const openProInvoice = async () => {
			const draft = await app.request<{ id: string }>("POST", "/invoices", {
				customer_id: customerId,
				currency: Currency.KES,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			expect([200, 201], JSON.stringify(draft.json)).toContain(draft.status);
			const line = await app.request("POST", "/invoice_line_items", {
				invoice_id: draft.json.id,
				price_id: await proPrice(PRO_AMOUNT),
				description: "Pro",
				quantity: 1,
				unit_amount: PRO_AMOUNT,
				currency: Currency.KES,
			});
			expect(line.status, JSON.stringify(line.json)).toBe(201);
			const open = await app.request<Invoice>(
				"POST",
				`/invoices/${draft.json.id}/finalize`,
				{ auto_advance: false },
			);
			expect(open.status, JSON.stringify(open.json)).toBe(200);
			expect(open.json.status).toBe(InvoiceStatus.OPEN);
			return readInvoice(draft.json.id);
		};

		const paidProInvoice = async () => {
			const open = await openProInvoice();
			const paid = await app.request("POST", `/invoices/${open.id}/pay`, {
				payment_method_id: methodId,
			});
			expect(paid.status, JSON.stringify(paid.json)).toBe(200);
			const invoice = await app.waitFor(
				() => readInvoice(open.id),
				(row) => row.status === InvoiceStatus.PAID,
			);
			expect(invoice).toMatchObject({
				total: PRO_TOTAL,
				tax: PRO_TAX,
				amount_paid: PRO_TOTAL,
			});
			expect(invoice.payment_intent_id).not.toBeNull();
			return invoice;
		};

		const credit = (body: CreditNoteBody, key?: string) =>
			app.request<CreditNote & ErrorBody>("POST", "/credit_notes", body, key);

		const creditNoteTotals = async (invoiceId: string) =>
			(
				await app.database.pool.query<{
					notes: number;
					amount: number;
					tax: number;
				}>(
					`select count(*)::int as notes,
					        coalesce(sum(amount), 0)::int as amount,
					        coalesce(sum(tax), 0)::int as tax
					   from credit_notes
					  where invoice_id = $1 and status = 'ISSUED'`,
					[stripPrefix(invoiceId)],
				)
			).rows[0]!;

		const customerBalance = async () =>
			Number(
				(
					await app.database.pool.query<{ balance: string }>(
						"select balance::text as balance from customer_balances where customer_id = $1 and currency = 'KES'",
						[stripPrefix(customerId)],
					)
				).rows[0]?.balance ?? 0,
			);

		const refundCount = async (paymentIntentId: string) =>
			(
				await app.database.pool.query<{ n: number }>(
					"select count(*)::int as n from refunds where payment_intent_id = $1",
					[stripPrefix(paymentIntentId)],
				)
			).rows[0]!.n;

		test("10 credit notes of KES 870 sent at once credit KES 1,740 and KES 240 of VAT, and 8 get CREDIT_NOTE_AMOUNT_EXCEEDS_INVOICE", async () => {
			const paid = await paidProInvoice();

			const answers = await Promise.all(
				Array.from({ length: 10 }, () =>
					credit({
						invoice_id: paid.id,
						amount: 87_000,
						outcome: CreditNoteOutcome.CUSTOMER_BALANCE,
					}),
				),
			);

			const created = answers.filter((answer) => answer.status === 201);
			const refused = answers.filter((answer) => answer.status !== 201);
			expect(created, JSON.stringify(answers.map((a) => a.json))).toHaveLength(
				2,
			);
			expect(refused).toHaveLength(8);
			for (const answer of refused) {
				expect(answer.status, JSON.stringify(answer.json)).toBe(409);
				expect(answer.json.error.code).toBe(
					"CREDIT_NOTE_AMOUNT_EXCEEDS_INVOICE",
				);
			}
			expect(await creditNoteTotals(paid.id)).toEqual({
				notes: 2,
				amount: PRO_TOTAL,
				tax: PRO_TAX,
			});
			expect(await customerBalance()).toBe(PRO_TOTAL);
			expect(await app.ledgerBalanced()).toBe(true);
		}, 120_000);

		test("a refund credit note of KES 1,000 then a direct refund of KES 1,000 refuses the second with 409 and reports KES 740 refundable", async () => {
			const paid = await paidProInvoice();
			const intentId = paid.payment_intent_id!;

			const note = await credit({
				invoice_id: paid.id,
				amount: 100_000,
				outcome: CreditNoteOutcome.REFUND,
			});
			expect(note.status, JSON.stringify(note.json)).toBe(201);
			expect(note.json.refund_id).not.toBeNull();

			const direct = await app.request<Refund & ErrorBody>("POST", "/refunds", {
				payment_intent_id: intentId,
				amount: 100_000,
			});

			expect(direct.status, JSON.stringify(direct.json)).toBe(409);
			expect(direct.json.error).toMatchObject({
				code: "REFUND_AMOUNT_EXCEEDS_PAYMENT",
			});
			expect(JSON.stringify(direct.json.error)).toContain(
				'"refundable_amount":74000',
			);
			expect(await refundCount(intentId)).toBe(1);
		}, 120_000);

		test("a credit note for the rounding line of an invoice is refused and credits nothing", async () => {
			seq += 1;
			const product = await app.request<{ id: string }>("POST", "/products", {
				name: `Rounded Pro ${seq}-${crypto.randomUUID().slice(0, 8)}`,
				type: Product.SERVICE,
				tax: 16,
			});
			const price = await app.request<{ id: string }>("POST", "/prices", {
				product_id: product.json.id,
				unit_amount: 10_033,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
			expect(price.status, JSON.stringify(price.json)).toBeLessThan(300);
			const subscription = await app.request<{ id: string }>(
				"POST",
				"/subscriptions",
				{
					customer_id: customerId,
					items: [{ price_id: price.json.id, quantity: 1 }],
					payment_method_id: methodId,
				},
			);
			expect(subscription.status, JSON.stringify(subscription.json)).toBe(201);
			const intents = await app.request<{ data: { id: string }[] }>(
				"GET",
				`/payment_intents?customer_id=${customerId}&limit=10`,
			);
			const confirmed = await app.request(
				"POST",
				`/payment_intents/${intents.json.data[0]!.id}/confirm`,
				{},
			);
			expect(confirmed.status, JSON.stringify(confirmed.json)).toBeLessThan(
				300,
			);
			const [paid] = await app.waitFor(
				async () =>
					(
						await app.request<{ data: Invoice[] }>(
							"GET",
							`/invoices?subscription_id=${subscription.json.id}&limit=10`,
						)
					).json.data,
				(rows) => rows.length === 1 && rows[0]!.status === InvoiceStatus.PAID,
			);
			const rounding = paid!.lines.filter((line) => line.amount < 0);
			expect(rounding).toHaveLength(1);
			expect(rounding[0]).toMatchObject({ description: "Rounding" });
			expect(paid!.total % 100).toBe(0);
			const balanceBefore = await customerBalance();

			const refusals = [];
			for (const amount of [Math.abs(rounding[0]!.amount), 1]) {
				refusals.push(
					await credit({
						invoice_id: paid!.id,
						lines: [{ invoice_item_id: rounding[0]!.id, amount }],
						outcome: CreditNoteOutcome.CUSTOMER_BALANCE,
					}),
				);
			}

			for (const refused of refusals) {
				expect(refused.status, JSON.stringify(refused.json)).toBe(409);
				expect(refused.json.error.code).toBe(
					"CREDIT_NOTE_AMOUNT_EXCEEDS_INVOICE",
				);
			}
			expect(await creditNoteTotals(paid!.id)).toEqual({
				notes: 0,
				amount: 0,
				tax: 0,
			});
			expect(await customerBalance()).toBe(balanceBefore);
			expect((await readInvoice(paid!.id)).amount_credited).toBe(0);
		}, 120_000);

		test("a refund retried with the same key after 24 hours returns IDEMPOTENCY_RECORD_EXPIRED and makes no second refund", async () => {
			const paid = await paidProInvoice();
			const intentId = paid.payment_intent_id!;
			const key = `refund-retry-${crypto.randomUUID()}`;
			const body = { payment_intent_id: intentId, amount: 50_000 };
			const first = await app.request<Refund & ErrorBody>(
				"POST",
				"/refunds",
				body,
				key,
			);
			expect(first.status, JSON.stringify(first.json)).toBe(201);
			expect(await refundCount(intentId)).toBe(1);
			// Idempotency expiry reads the real clock, so the record is aged in the database instead of advancing the test clock.
			const aged = await app.database.pool.query(
				`update idempotency_records
				    set expires_at = now() - interval '1 second'
				  where key = $1`,
				[key],
			);
			expect(aged.rowCount).toBe(1);

			const retry = await app.request<Refund & ErrorBody>(
				"POST",
				"/refunds",
				body,
				key,
			);

			expect(retry.status, JSON.stringify(retry.json)).toBeGreaterThanOrEqual(
				400,
			);
			expect(retry.json.error.code).toBe("IDEMPOTENCY_RECORD_EXPIRED");
			expect(await refundCount(intentId)).toBe(1);
		}, 120_000);

		test("a credit note on an UNCOLLECTIBLE invoice returns 409 and changes nothing", async () => {
			const open = await openProInvoice();
			const marked = await app.request<Invoice>(
				"POST",
				`/invoices/${open.id}/mark_uncollectible`,
				{},
			);
			expect(marked.status, JSON.stringify(marked.json)).toBe(200);
			expect(marked.json.status).toBe(InvoiceStatus.UNCOLLECTIBLE);
			const before = await readInvoice(open.id);
			const balanceBefore = await customerBalance();

			const refused = await credit({
				invoice_id: open.id,
				amount: 50_000,
				outcome: CreditNoteOutcome.REDUCE_AMOUNT_DUE,
			});

			expect(refused.status, JSON.stringify(refused.json)).toBe(409);
			expect(await creditNoteTotals(open.id)).toEqual({
				notes: 0,
				amount: 0,
				tax: 0,
			});
			expect(await readInvoice(open.id)).toEqual(before);
			expect(await customerBalance()).toBe(balanceBefore);
		}, 120_000);
	},
);
