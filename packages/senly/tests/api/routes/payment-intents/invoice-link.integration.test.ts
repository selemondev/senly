import { ApiError, EndpointError } from "@senly/errors";
import { DARAJA_PROVIDER_ID } from "@senly/provider/daraja";
import { CollectionMethod, Currency, InvoiceStatus } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	confirmPaymentIntent,
	retrievePaymentIntent,
	createPaymentIntent,
	updatePaymentIntent,
} from "@/core/api/routes/payment-intents/index";
import { stripPrefix } from "@/core/db/utils";
import type { InvoiceResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type {
	DirectEndpoint,
	DirectEndpointInput,
} from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

const INVOICE_TOTAL = 100_000;

type PaymentIntentEndpoint =
	| ReturnType<typeof createPaymentIntent>
	| ReturnType<typeof updatePaymentIntent>
	| ReturnType<typeof confirmPaymentIntent>;

interface PaymentIntentBody {
	id?: string;
	amount?: number;
	invoice_id?: string | null;
	status?: string;
	metadata?: Record<string, string | number | boolean | null>;
}

interface CreatePaymentIntentBody {
	amount: number;
	customer_id: string;
	invoice_id?: string;
	provider?: string;
	description?: string;
}

interface Outcome {
	status: number;
	code: string | null;
	message: string | null;
	body: PaymentIntentBody | null;
}

describe.skipIf(skip !== null)(
	"payment intents linked to an invoice (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;

		beforeAll(async () => {
			const paymentRegistry = createTestPaymentRegistry();
			kit = await createTestDatabase(undefined, () => paymentRegistry);
			context = partialFake<PaymentContext & { requestId: string }>({
				options: { version: "2026-11-26" },
				version: "2026-11-26",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				paymentRegistry,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "payment-intent-invoice-link-test",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			});
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		const invoke = async (
			endpoint: PaymentIntentEndpoint,
			input: DirectEndpointInput,
		): Promise<Outcome> => {
			try {
				// SAFETY: better-call endpoints accept direct invocation with context, request, and asResponse.
				const call = endpoint as DirectEndpoint;
				// SAFETY: asResponse: true makes the better-call endpoint resolve to a Web Response.
				const response = (await call({
					context,
					...input,
					request:
						input.request ??
						new Request("https://merchant.example.com", {
							method: "POST",
							headers: { "idempotency-key": `key-${crypto.randomUUID()}` },
						}),
					asResponse: true,
				})) as Response;
				// SAFETY: payment intent endpoints return JSON matching PaymentIntentBody.
				const body = (await response.json()) as PaymentIntentBody;
				return {
					status: response.status,
					code: null,
					message: null,
					body,
				};
			} catch (error) {
				const cause = error instanceof EndpointError ? error.cause : error;
				if (cause instanceof ApiError) {
					return {
						status: Number(cause.statusCode),
						code: cause.errorCode,
						message: cause.message,
						body: null,
					};
				}
				throw error;
			}
		};

		let seq = 0;
		const seedCustomer = () => {
			seq += 1;
			return kit.internalAdapter.createCustomer({
				email: `invoice-link-${Date.now()}-${seq}@example.com`,
				first_name: "Wanjiku",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
		};

		const seedInvoice = async (
			customerId: string,
			finalize = true,
		): Promise<InvoiceResponse> => {
			const draft = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customerId,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			await kit.internalAdapter.createInvoiceItem({
				invoice_id: draft.id,
				description: "Consulting",
				quantity: 1,
				unit_amount: INVOICE_TOTAL,
				currency: Currency.KES,
			});
			if (!finalize) return draft;
			const open = await kit.internalAdapter.finalizeInvoice(draft.id);
			if (!open) throw new Error("finalize returned nothing");
			return open;
		};

		const create = (body: CreatePaymentIntentBody) =>
			invoke(createPaymentIntent(rateLimiters), {
				method: "POST",
				body: {
					phone_number: "+254712345678",
					currency: Currency.KES,
					...body,
				},
			});

		const intentsFor = async (invoiceId: string) =>
			(
				await kit.pool.query(
					"select id from payment_intents where invoice_id = $1",
					[stripPrefix(invoiceId)],
				)
			).rowCount;

		test("rejects an amount above the invoice's amount due", async () => {
			const customer = await seedCustomer();
			const invoice = await seedInvoice(customer.id);

			const outcome = await create({
				amount: INVOICE_TOTAL + 1,
				customer_id: customer.id,
				invoice_id: invoice.id,
			});

			expect(outcome).toMatchObject({
				status: 400,
				code: "PAYMENT_AMOUNT_EXCEEDS_INVOICE_BALANCE",
			});
			expect(outcome.message).toContain(`at most ${INVOICE_TOTAL}`);
			expect(await intentsFor(invoice.id)).toBe(0);
		});

		test("rejects another customer's invoice", async () => {
			const owner = await seedCustomer();
			const other = await seedCustomer();
			const invoice = await seedInvoice(owner.id);

			const outcome = await create({
				amount: INVOICE_TOTAL,
				customer_id: other.id,
				invoice_id: invoice.id,
			});

			expect(outcome).toMatchObject({
				status: 400,
				code: "INVOICE_CUSTOMER_MISMATCH",
			});
			expect(outcome.message).toContain(owner.id);
			expect(await intentsFor(invoice.id)).toBe(0);
		});

		test.each([
			["DRAFT", InvoiceStatus.DRAFT],
			["VOID", InvoiceStatus.VOID],
			["PAID", InvoiceStatus.PAID],
		])("rejects a %s invoice", async (_name, status) => {
			const customer = await seedCustomer();
			const invoice = await seedInvoice(
				customer.id,
				status !== InvoiceStatus.DRAFT,
			);
			if (status === InvoiceStatus.VOID) {
				await kit.internalAdapter.voidInvoice(invoice.id);
			}
			if (status === InvoiceStatus.PAID) {
				await kit.internalAdapter.payInvoiceIfCurrent(
					invoice.id,
					[InvoiceStatus.OPEN],
					{ amount_paid: INVOICE_TOTAL },
				);
			}

			const outcome = await create({
				amount: 1,
				customer_id: customer.id,
				invoice_id: invoice.id,
			});

			expect(outcome).toMatchObject({ status: 409, code: "INVOICE_NOT_OPEN" });
			expect(outcome.message).toContain(status);
			expect(await intentsFor(invoice.id)).toBe(0);
		});

		test("accepts exactly the amount due", async () => {
			const customer = await seedCustomer();
			const invoice = await seedInvoice(customer.id);

			const outcome = await create({
				amount: INVOICE_TOTAL,
				customer_id: customer.id,
				invoice_id: invoice.id,
			});

			expect(outcome.status).toBe(201);
			expect(outcome.body).toMatchObject({
				amount: INVOICE_TOTAL,
				invoice_id: invoice.id,
			});
		});

		test("accepts a partial amount", async () => {
			const customer = await seedCustomer();
			const invoice = await seedInvoice(customer.id);

			const outcome = await create({
				amount: 40_000,
				customer_id: customer.id,
				invoice_id: invoice.id,
			});

			expect(outcome.status).toBe(201);
		});

		test("measures the balance from amount due after a partial payment", async () => {
			const customer = await seedCustomer();
			const invoice = await seedInvoice(customer.id);
			await kit.internalAdapter.payInvoiceIfCurrent(
				invoice.id,
				[InvoiceStatus.OPEN],
				{ amount_paid: 60_000 },
			);

			const over = await create({
				amount: 40_001,
				customer_id: customer.id,
				invoice_id: invoice.id,
			});
			const exact = await create({
				amount: 40_000,
				customer_id: customer.id,
				invoice_id: invoice.id,
			});

			expect(over).toMatchObject({
				status: 400,
				code: "PAYMENT_AMOUNT_EXCEEDS_INVOICE_BALANCE",
			});
			expect(exact.status).toBe(201);
		});

		test("rejects an update that raises the amount above the amount due", async () => {
			const customer = await seedCustomer();
			const invoice = await seedInvoice(customer.id);
			const created = await create({
				amount: 50_000,
				customer_id: customer.id,
				invoice_id: invoice.id,
			});
			const id = String(created.body?.id);
			const update = (amount: number) =>
				invoke(updatePaymentIntent(rateLimiters), {
					method: "PUT",
					params: { id },
					body: { amount },
				});

			const over = await update(INVOICE_TOTAL + 100);
			const exact = await update(INVOICE_TOTAL);

			expect(over).toMatchObject({
				status: 400,
				code: "PAYMENT_AMOUNT_EXCEEDS_INVOICE_BALANCE",
			});
			expect(exact.status).toBe(200);
			expect(exact.body).toMatchObject({ amount: INVOICE_TOTAL });
		});

		test("replays a completed create after its invoice is paid", async () => {
			const customer = await seedCustomer();
			const invoice = await seedInvoice(customer.id);
			const key = `replay-${crypto.randomUUID()}`;
			// SAFETY: better-call endpoints accept direct invocation with context, body, request, and asResponse.
			const callCreate = createPaymentIntent(rateLimiters) as DirectEndpoint;
			const send = async (): Promise<Response> => {
				// SAFETY: asResponse: true makes the better-call endpoint resolve to a Web Response.
				return (await callCreate({
					method: "POST",
					body: {
						amount: INVOICE_TOTAL,
						currency: Currency.KES,
						phone_number: "+254712345678",
						customer_id: customer.id,
						invoice_id: invoice.id,
					},
					context,
					request: new Request("https://merchant.example.com", {
						method: "POST",
						headers: { "idempotency-key": key },
					}),
					asResponse: true,
				})) as Response;
			};

			const first = await send();
			await kit.internalAdapter.payInvoiceIfCurrent(
				invoice.id,
				[InvoiceStatus.OPEN],
				{ amount_paid: INVOICE_TOTAL },
			);
			const retry = await send();

			expect(first.status).toBe(201);
			expect(retry.status).toBe(201);
			const firstBody: unknown = await first.json();
			const retryBody: unknown = await retry.json();
			expect(retryBody).toEqual(firstBody);
		});

		test("a changed amount cannot be confirmed with earlier terms, even on retry", async () => {
			const customer = await seedCustomer();
			const invoice = await seedInvoice(customer.id);
			const created = await create({
				amount: 50_000,
				customer_id: customer.id,
				invoice_id: invoice.id,
			});
			const id = String(created.body?.id);
			const expected_money = { amount: 50_000, currency: Currency.KES };
			// SAFETY: asResponse returns a Web Response, checked below before reading its headers.
			const retrieve = retrievePaymentIntent(rateLimiters) as DirectEndpoint;
			const read = await retrieve({
				context,
				method: "GET",
				query: {},
				params: { id },
				asResponse: true,
				request: new Request("https://merchant.example.com"),
			});
			expect(read).toBeInstanceOf(Response);
			if (read instanceof Response)
				expect(read.headers.get("senly-confirmation-precondition")).toBe(
					"amount-currency-v1",
				);
			const changed = await invoke(updatePaymentIntent(rateLimiters), {
				method: "PUT",
				params: { id },
				body: { amount: 60_000 },
			});
			expect(changed.status).toBe(200);
			const request = new Request("https://merchant.example.com", {
				method: "POST",
				headers: { "idempotency-key": "stale-terms-" + id },
			});
			for (let n = 0; n < 2; n++) {
				const outcome = await invoke(confirmPaymentIntent(rateLimiters), {
					method: "POST",
					params: { id },
					query: {},
					body: { expected_money },
					request,
				});
				expect(outcome).toMatchObject({
					status: 409,
					code: "PAYMENT_INTENT_AMOUNT_STALE",
				});
			}
			expect(
				await kit.internalAdapter.confirmPaymentIntent(id, { expected_money }),
			).toBeNull();
			expect(await kit.internalAdapter.findPaymentIntentById(id)).toMatchObject(
				{ status: created.body?.status, amount: 60_000, latest_attempt: null },
			);
		});
		test("refuses to confirm once the invoice is paid by another payment", async () => {
			const customer = await seedCustomer();
			const invoice = await seedInvoice(customer.id);
			const created = await create({
				amount: INVOICE_TOTAL,
				customer_id: customer.id,
				invoice_id: invoice.id,
			});
			const id = String(created.body?.id);
			await kit.internalAdapter.payInvoiceIfCurrent(
				invoice.id,
				[InvoiceStatus.OPEN],
				{ amount_paid: INVOICE_TOTAL },
			);
			const touchedQueues: string[] = [];
			const recordingQueues = new Proxy(
				{},
				{
					get: (_target, name) => {
						touchedQueues.push(String(name));
						return undefined;
					},
				},
			);

			const outcome = await invoke(confirmPaymentIntent(rateLimiters), {
				method: "POST",
				params: { id },
				query: {},
				body: {},
				context: { ...context, internalQueues: recordingQueues },
			});

			expect(outcome).toMatchObject({ status: 409, code: "INVOICE_NOT_OPEN" });
			expect(outcome.message).toContain(InvoiceStatus.PAID);
			expect(touchedQueues).toEqual([]);
			const intent = await kit.internalAdapter.findPaymentIntentById(id);
			expect(intent?.status).toBe(created.body?.status);
		});

		test("ignores caller-supplied _senly_* metadata keys on update and treats _senly_*-only updates as no-ops", async () => {
			const customer = await seedCustomer();
			const created = await create({
				amount: 50_000,
				customer_id: customer.id,
				provider: DARAJA_PROVIDER_ID,
			});
			expect(created.body?.id).toBeDefined();
			const id = String(created.body?.id);
			const initialPayer = await kit.internalAdapter.findPaymentIntentPayer(id);
			expect(initialPayer).toEqual({
				phone_number: "+254712345678",
				provider: DARAJA_PROVIDER_ID,
			});

			const updated = await invoke(updatePaymentIntent(rateLimiters), {
				method: "PUT",
				params: { id },
				body: {
					metadata: {
						_senly_phone_number: "not-a-phone",
						_senly_provider: "FAKE",
						order_id: "1",
					},
				},
			});

			expect(updated.status).toBe(200);
			expect(updated.body?.metadata).toEqual({ order_id: "1" });
			expect(await kit.internalAdapter.findPaymentIntentPayer(id)).toEqual(
				initialPayer,
			);

			const eventsBeforeNoop = (
				await kit.pool.query<{ n: number }>(
					`select count(*)::int as n from events where type = 'payment_intent.updated' and data->'object'->>'id' = $1`,
					[id],
				)
			).rows[0]?.n;

			const noop = await invoke(updatePaymentIntent(rateLimiters), {
				method: "PUT",
				params: { id },
				body: {
					metadata: {
						_senly_phone_number: "999999999",
						_senly_provider: "FAKE",
						order_id: "1",
					},
				},
			});

			expect(noop.status).toBe(200);
			expect(noop.body?.metadata).toEqual({ order_id: "1" });
			expect(await kit.internalAdapter.findPaymentIntentPayer(id)).toEqual(
				initialPayer,
			);
			const eventsAfterNoop = (
				await kit.pool.query<{ n: number }>(
					`select count(*)::int as n from events where type = 'payment_intent.updated' and data->'object'->>'id' = $1`,
					[id],
				)
			).rows[0]?.n;
			expect(eventsAfterNoop).toBe(eventsBeforeNoop);
		});

		test("payment_intent.updated after a phone change lists only intent fields and never the phone", async () => {
			const customer = await seedCustomer();
			const created = await create({
				amount: 50_000,
				customer_id: customer.id,
				provider: DARAJA_PROVIDER_ID,
				description: "Before",
			});
			expect(created.body?.id).toBeDefined();
			const id = String(created.body?.id);

			const updated = await invoke(updatePaymentIntent(rateLimiters), {
				method: "PUT",
				params: { id },
				body: { phone_number: "+254798765432", description: "After" },
			});

			expect(updated.status).toBe(200);
			const { rows } = await kit.pool.query<{
				data: { previous_attributes: Record<string, string | null> };
			}>(
				"select data from events where type = 'payment_intent.updated' and object_id = $1",
				[stripPrefix(id)],
			);
			const payload = JSON.stringify(rows.map((row) => row.data));
			expect(rows.map((row) => row.data.previous_attributes)).toEqual([
				{ description: "Before" },
			]);
			expect(payload).not.toContain("712345678");
			expect(payload).not.toContain("798765432");
		});
	},
);
