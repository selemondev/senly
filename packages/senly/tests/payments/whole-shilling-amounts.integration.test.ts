import {
	CollectionMethod,
	Currency,
	formatMoney,
	InvoiceStatus,
	money,
	PaymentIntentStatus,
	Price,
	Product,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { runWithClock } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import * as simulatorFetch from "@/core/providers/daraja/simulator/fetch";
import { priceCreateSchema } from "@/core/schemas";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const realCreateSimulatorFetch = simulatorFetch.createSimulatorFetch;
const START = new Date("2030-01-01T00:00:00Z");
const PHONE = "+254708000001";

type ErrorBody = {
	error: {
		code: string;
		message: string;
		param?: string;
		context?: Record<string, unknown>;
	};
};
type Intent = { id: string; status: string; amount: number };
type StkRequest = { Amount: number };

describe.skipIf(skip !== null)(
	"payments refuse amounts that are not whole shillings (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		let customerId: string;
		let methodId: string;
		const stkRequests: StkRequest[] = [];
		const spy = vi.spyOn(simulatorFetch, "createSimulatorFetch");

		beforeAll(async () => {
			spy.mockImplementation((deps) => {
				const inner = realCreateSimulatorFetch(deps);
				// SAFETY: the simulator fetch takes a path and a JSON body string and resolves to a result record.
				const forward = inner as unknown as (
					path: string,
					init?: { body?: string },
				) => Promise<unknown>;
				const recording = async (path: string, init?: { body?: string }) => {
					if (path === "/mpesa/stkpush/v1/processrequest") {
						// SAFETY: the Daraja client always sends a JSON string built from its STK payload.
						stkRequests.push(JSON.parse(init?.body ?? "{}") as StkRequest);
					}
					return forward(path, init);
				};
				// SAFETY: the client only calls the function with a path and an init body, as `recording` accepts.
				return recording as unknown as typeof inner;
			});
			app = await createTestClockApp();
			const clock = await app.clock("whole shillings", START);
			const customer = await app.customer(clock.id, PHONE);
			customerId = customer.id;
			const method = await app.request<{ id: string }>(
				"POST",
				"/payment_methods",
				{
					customer_id: customer.id,
					phone_number: customer.phone_number,
					provider: "DARAJA",
				},
			);
			expect(method.status, JSON.stringify(method.json)).toBe(201);
			methodId = method.json.id;
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
			spy.mockRestore();
		}, 120_000);

		const count = async (table: "payment_intents" | "ledger_entries") =>
			(
				await app.database.pool.query<{ n: number }>(
					`select count(*)::int as n from ${table}`,
				)
			).rows[0]!.n;

		const snapshot = async () => ({
			intents: await count("payment_intents"),
			ledger: await count("ledger_entries"),
			stk: stkRequests.length,
		});

		const createIntent = (amount: number) =>
			app.request<Intent & ErrorBody>("POST", "/payment_intents", {
				amount,
				currency: Currency.KES,
				customer_id: customerId,
				phone_number: PHONE,
				provider: "DARAJA",
			});

		const intentRow = async (id: string) =>
			(await app.request<Intent>("GET", `/payment_intents/${id}`)).json;

		test.each([1, 99, 150, 250_001])(
			"refuses to create a payment intent of %i minor units before any insert, M-PESA request or ledger posting",
			async (amount) => {
				const before = await snapshot();

				const created = await createIntent(amount);

				expect(created.status, JSON.stringify(created.json)).toBe(400);
				expect(created.json.error).toMatchObject({
					code: "INVALID_AMOUNT",
					param: "amount",
					context: { amount },
				});
				expect(created.json.error.message).toBe(
					`Amount is ${amount} minor units (${formatMoney(money(amount, Currency.KES))}), but payments in KES take a multiple of 100 minor units`,
				);
				expect(await snapshot()).toEqual(before);
			},
			120_000,
		);

		test("charges KES 1 for 100 minor units and posts exactly 100 to the ledger, with no credits", async () => {
			const created = await createIntent(100);
			expect(created.status, JSON.stringify(created.json)).toBe(201);
			const before = stkRequests.length;

			const confirmed = await app.request(
				"POST",
				`/payment_intents/${created.json.id}/confirm`,
				{},
			);
			expect(confirmed.status, JSON.stringify(confirmed.json)).toBe(200);

			const settled = await app.waitFor(
				() => intentRow(created.json.id),
				(intent) => intent.status === PaymentIntentStatus.SUCCEEDED,
			);
			expect(settled.amount).toBe(100);
			expect(stkRequests.slice(before)).toEqual([
				expect.objectContaining({ Amount: 1 }),
			]);

			const { rows } = await app.database.pool.query<{
				account: string;
				direction: string;
				amount: number;
			}>(
				"select account, direction, amount::int from ledger_entries where source_type = 'payment_intent' and source_id = $1",
				[stripPrefix(created.json.id)],
			);
			expect(rows.length).toBeGreaterThan(0);
			expect(rows.map((row) => row.account)).not.toContain("CREDITS_LIABILITY");
			for (const direction of ["DEBIT", "CREDIT"]) {
				expect(
					rows
						.filter((row) => row.direction === direction)
						.reduce((sum, row) => sum + row.amount, 0),
				).toBe(100);
			}
			expect(await app.ledgerBalanced()).toBe(true);
		}, 120_000);

		test("refuses to raise a payment intent to 150 minor units", async () => {
			const created = await createIntent(200);
			expect(created.status, JSON.stringify(created.json)).toBe(201);
			const before = await snapshot();

			const updated = await app.request<ErrorBody>(
				"PUT",
				`/payment_intents/${created.json.id}`,
				{ amount: 150 },
			);

			expect(updated.status, JSON.stringify(updated.json)).toBe(400);
			expect(updated.json.error).toMatchObject({ code: "INVALID_AMOUNT" });
			expect((await intentRow(created.json.id)).amount).toBe(200);
			expect(await snapshot()).toEqual(before);
		}, 120_000);

		test("refuses to confirm a payment intent that holds 150 minor units", async () => {
			const stored = await app.context.internalAdapter.createPaymentIntent(
				{
					amount: 150,
					currency: Currency.KES,
					phone_number: PHONE,
					customer_id: customerId,
					provider: "DARAJA",
				},
				{ receivedPayment: true },
			);
			const before = await snapshot();

			const confirmed = await app.request<ErrorBody>(
				"POST",
				`/payment_intents/${stored.id}/confirm`,
				{},
			);

			expect(confirmed.status, JSON.stringify(confirmed.json)).toBe(400);
			expect(confirmed.json.error).toMatchObject({ code: "INVALID_AMOUNT" });
			expect((await intentRow(stored.id)).status).toBe(
				PaymentIntentStatus.REQUIRES_CONFIRMATION,
			);
			expect(await snapshot()).toEqual(before);
		}, 120_000);

		const seedVatPrice = async () => {
			const product = await app.request<{ id: string }>("POST", "/products", {
				name: `Field notebook ${crypto.randomUUID().slice(0, 8)}`,
				type: Product.SERVICE,
				tax: 16,
			});
			return app.context.internalAdapter.createPrice(
				priceCreateSchema.parse({
					currency: Currency.KES,
					product_id: product.json.id,
					unit_amount: 999,
					type: Price.ONE_TIME,
				}),
			);
		};

		test("refuses to pay an invoice whose amount due is 3477 with VAT, and refuses the same amount sent as the amount to pay", async () => {
			const price = await seedVatPrice();
			const draft = await app.request<{ id: string }>("POST", "/invoices", {
				currency: Currency.KES,
				customer_id: customerId,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			expect([200, 201], JSON.stringify(draft.json)).toContain(draft.status);
			const line = await app.request("POST", "/invoice_line_items", {
				currency: Currency.KES,
				invoice_id: draft.json.id,
				price_id: price.id,
				description: "Field notebook",
				quantity: 3,
				unit_amount: 999,
			});
			expect(line.status, JSON.stringify(line.json)).toBe(201);
			const refusedFinalize = await app.request<ErrorBody>(
				"POST",
				`/invoices/${draft.json.id}/finalize`,
				{ auto_advance: false },
			);
			expect(refusedFinalize.status, JSON.stringify(refusedFinalize.json)).toBe(
				400,
			);
			expect(refusedFinalize.json.error).toMatchObject({
				code: "INVALID_AMOUNT",
				param: "amount_due",
				context: { amount: 3_477 },
			});
			const open = await app.context.internalAdapter.finalizeInvoice(
				draft.json.id,
				{ auto_advance: false },
			);
			expect(open).toMatchObject({
				status: InvoiceStatus.OPEN,
				tax: 480,
				total: 3_477,
				amount_due: 3_477,
			});
			const before = await snapshot();

			const refused = [
				await app.request<ErrorBody>("POST", `/invoices/${draft.json.id}/pay`, {
					payment_method_id: methodId,
				}),
				await app.request<ErrorBody>("POST", `/invoices/${draft.json.id}/pay`, {
					payment_method_id: methodId,
					amount: 3_477,
				}),
			];
			const overpay = await app.request<ErrorBody>(
				"POST",
				`/invoices/${draft.json.id}/pay`,
				{ payment_method_id: methodId, amount: 3_500 },
			);

			for (const result of refused) {
				expect(result.status, JSON.stringify(result.json)).toBe(400);
				expect(result.json.error).toMatchObject({
					code: "INVALID_AMOUNT",
					param: "amount",
					context: { amount: 3_477 },
				});
				expect(result.json.error.message).toContain("KES 34.77");
			}
			expect(overpay.status, JSON.stringify(overpay.json)).toBe(422);
			expect(overpay.json.error.code).toBe("INVOICE_PAYMENT_AMOUNT_INVALID");
			expect(await snapshot()).toEqual(before);
			expect(
				(await app.context.internalAdapter.findInvoiceById(draft.json.id))
					?.status,
			).toBe(InvoiceStatus.OPEN);
		}, 120_000);

		test("refuses a part payment of 3400 on the 3477 invoice because 77 would stay due", async () => {
			const price = await seedVatPrice();
			const draft = await app.request<{ id: string }>("POST", "/invoices", {
				currency: Currency.KES,
				customer_id: customerId,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			await app.request("POST", "/invoice_line_items", {
				currency: Currency.KES,
				invoice_id: draft.json.id,
				price_id: price.id,
				description: "Field notebook",
				quantity: 3,
				unit_amount: 999,
			});
			await app.context.internalAdapter.finalizeInvoice(draft.json.id, {
				auto_advance: false,
			});
			const before = await snapshot();

			const refused = await app.request<ErrorBody>(
				"POST",
				`/invoices/${draft.json.id}/pay`,
				{ payment_method_id: methodId, amount: 3_400 },
			);

			expect(refused.status, JSON.stringify(refused.json)).toBe(400);
			expect(refused.json.error).toMatchObject({
				code: "INVALID_AMOUNT",
				param: "amount",
				context: { amount: 3_400, amount_due: 3_477, remainder: 77 },
			});
			expect(refused.json.error.message).toContain("leaves 77 minor units");
			expect(await snapshot()).toEqual(before);
		}, 120_000);

		test("pays a part of a whole-shilling invoice for KES 30 and leaves KES 70 due", async () => {
			const draft = await app.request<{ id: string }>("POST", "/invoices", {
				currency: Currency.KES,
				customer_id: customerId,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			await app.request("POST", "/invoice_line_items", {
				currency: Currency.KES,
				invoice_id: draft.json.id,
				description: "Consulting",
				unit_amount: 10_000,
			});
			await app.request("POST", `/invoices/${draft.json.id}/finalize`, {
				auto_advance: false,
			});
			const before = stkRequests.length;

			const paid = await app.request("POST", `/invoices/${draft.json.id}/pay`, {
				payment_method_id: methodId,
				amount: 3_000,
			});

			expect(paid.status, JSON.stringify(paid.json)).toBe(200);
			await app.waitFor(
				async () => stkRequests.length,
				(length) => length > before,
			);
			expect(stkRequests.slice(before)).toEqual([
				expect.objectContaining({ Amount: 30 }),
			]);
			const invoice = await app.waitFor(
				async () =>
					(
						await app.request<{ amount_due: number; amount_paid: number }>(
							"GET",
							`/invoices/${draft.json.id}`,
						)
					).json,
				(row) => row.amount_paid === 3_000,
			);
			expect(invoice.amount_due).toBe(7_000);
		}, 120_000);

		test("refuses checkout pay when the session total with VAT is not whole shillings", async () => {
			const price = await seedVatPrice();
			const sessionRequest = {
				mode: "PAYMENT" as const,
				customer_id: customerId,
				success_url: "/thanks",
				cancel_url: "/cancel",
				line_items: [{ price_id: price.id, quantity: 3 }],
				checkout: { base_url: "https://shop.example.co.ke" },
			};
			const refusedCreate = await app.request<ErrorBody>(
				"POST",
				"/checkout/sessions",
				sessionRequest,
			);
			expect(refusedCreate.status, JSON.stringify(refusedCreate.json)).toBe(
				400,
			);
			expect(refusedCreate.json.error).toMatchObject({
				code: "INVALID_AMOUNT",
				param: "line_items",
				context: { amount: 3_477 },
			});
			const customer =
				await app.context.internalAdapter.findCustomerById(customerId);
			const session = await runWithClock(
				await resolveRowClock(
					app.context.internalAdapter,
					customer?.test_clock_id ?? null,
				),
				() =>
					app.context.internalAdapter.createCheckoutSession({
						...sessionRequest,
						currency: Currency.KES,
						customer_id: stripPrefix(customerId),
						customer_email: customer?.email ?? "",
						line_items: [{ price_id: stripPrefix(price.id), quantity: 3 }],
					}),
			);
			const view = (
				await app.request<{ amount_total: number }>(
					"GET",
					`/checkout/sessions/public/${session.public_token}`,
				)
			).json;
			expect(view.amount_total % 100).not.toBe(0);
			const before = await snapshot();

			const paid = await app.request<ErrorBody>(
				"POST",
				`/checkout/sessions/public/${session.public_token}/pay`,
				{ phone_number: PHONE },
			);

			expect(paid.status, JSON.stringify(paid.json)).toBe(400);
			expect(paid.json.error).toMatchObject({
				code: "INVALID_AMOUNT",
				context: { amount: view.amount_total },
			});
			expect(await snapshot()).toEqual(before);
		}, 120_000);

		test("pre-method endpoints accept an on-step amount above M-PESA's maximum, and M-PESA confirm refuses it with PAYMENT_AMOUNT_EXCEEDS_LIMIT", async () => {
			const aboveMpesaMax = 30_000_000;

			const createdIntent = await createIntent(aboveMpesaMax);
			expect(createdIntent.status, JSON.stringify(createdIntent.json)).toBe(
				201,
			);

			const product = await app.request<{ id: string }>("POST", "/products", {
				name: `Enterprise plan ${crypto.randomUUID().slice(0, 8)}`,
				type: Product.SERVICE,
			});
			expect([200, 201], JSON.stringify(product.json)).toContain(
				product.status,
			);
			const price = await app.request<{ id: string }>("POST", "/prices", {
				currency: Currency.KES,
				product_id: product.json.id,
				unit_amount: aboveMpesaMax,
				type: "ONE_TIME",
			});
			expect([200, 201], JSON.stringify(price.json)).toContain(price.status);

			const session = await app.request<{ id: string }>(
				"POST",
				"/checkout/sessions",
				{
					mode: "PAYMENT",
					customer_id: customerId,
					success_url: "/thanks",
					cancel_url: "/cancel",
					line_items: [{ price_id: price.json.id, quantity: 1 }],
					checkout: { base_url: "https://shop.example.co.ke" },
				},
			);
			expect([200, 201], JSON.stringify(session.json)).toContain(
				session.status,
			);

			const draft = await app.request<{ id: string }>("POST", "/invoices", {
				currency: Currency.KES,
				customer_id: customerId,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			expect([200, 201], JSON.stringify(draft.json)).toContain(draft.status);
			const line = await app.request("POST", "/invoice_line_items", {
				currency: Currency.KES,
				invoice_id: draft.json.id,
				description: "Enterprise seat",
				unit_amount: aboveMpesaMax,
			});
			expect(line.status, JSON.stringify(line.json)).toBe(201);
			const finalized = await app.request<{ amount_due: number }>(
				"POST",
				`/invoices/${draft.json.id}/finalize`,
				{ auto_advance: false },
			);
			expect(finalized.status, JSON.stringify(finalized.json)).toBe(200);
			expect(finalized.json.amount_due).toBe(aboveMpesaMax);

			const confirmed = await app.request<ErrorBody>(
				"POST",
				`/payment_intents/${createdIntent.json.id}/confirm`,
				{},
			);
			expect(confirmed.status, JSON.stringify(confirmed.json)).toBe(400);
			expect(confirmed.json.error).toMatchObject({
				code: "PAYMENT_AMOUNT_EXCEEDS_LIMIT",
				context: { amount: aboveMpesaMax, limit: 25_000_000 },
			});
		}, 120_000);
	},
);
