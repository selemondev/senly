import { EndpointError } from "@senly/errors";
import {
	CollectionMethod,
	Currency,
	Price,
	ProrationBehavior,
	Product,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import * as z from "zod";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	createInvoiceItem,
	retrieveInvoiceItem,
	updateInvoiceItem,
} from "@/core/api/routes/invoice-items/index";
import { stripPrefix } from "@/core/db/utils";
import type { InvoiceItemsResponse } from "@/core/schemas";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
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

interface LineItemPayload {
	invoice_id?: string;
	description?: string;
	currency?: string;
	quantity?: number;
	unit_amount?: number;
}

const errorResponseSchema = z.object({
	statusCode: z.number(),
	errorCode: z.string().optional(),
	body: z.object({ code: z.string().optional() }).optional(),
});

// STRUCTURAL: extracts status and error code from thrown endpoint errors caught in a catch block.
const failureOf = (error: unknown) => {
	const cause = error instanceof EndpointError ? error.cause : error;
	const parsed = errorResponseSchema.safeParse(cause);
	if (!parsed.success) throw error;
	return {
		status: parsed.data.statusCode,
		body: {
			error: { code: parsed.data.errorCode ?? parsed.data.body?.code },
		},
	};
};

const INT32_MAX = 2_147_483_647;
const QUANTITY_FOR_2_POW_54 = 2 ** 23;

describe.skipIf(skip !== null)(
	"invoice line amounts above 2^31 (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;
		let seq = 0;

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = partialFake<PaymentContext & { requestId: string }>({
				options: { version: "2026-11-26" },
				version: "2026-11-26",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "line-amount-limits-test",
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

		// SAFETY: better-call endpoints accept DirectEndpointInput when invoked directly with asResponse: true.
		const createInvoiceItemRoute = createInvoiceItem(
			rateLimiters,
		) as DirectEndpoint;
		// SAFETY: better-call endpoints accept DirectEndpointInput when invoked directly with asResponse: true.
		const updateInvoiceItemRoute = updateInvoiceItem(
			rateLimiters,
		) as DirectEndpoint;
		// SAFETY: better-call endpoints accept DirectEndpointInput when invoked directly with asResponse: true.
		const retrieveInvoiceItemRoute = retrieveInvoiceItem(
			rateLimiters,
		) as DirectEndpoint;

		const send = async (
			endpoint: DirectEndpoint,
			input: { body?: LineItemPayload; params?: Record<string, string> },
		) => {
			try {
				// SAFETY: passing asResponse: true makes better-call return a Web Response.
				const response = (await endpoint({
					...input,
					context,
					asResponse: true,
				})) as Response;
				return { status: response.status, body: await response.json() };
			} catch (error) {
				return failureOf(error);
			}
		};

		const seedCustomer = () => {
			seq += 1;
			return kit.internalAdapter.createCustomer({
				email: `line-limits-${Date.now()}-${seq}@example.com`,
				first_name: "Njeri",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
		};

		const seedDraft = async () =>
			kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: (await seedCustomer()).id,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});

		const createLine = (invoiceId: string, extra: LineItemPayload) =>
			send(createInvoiceItemRoute, {
				body: {
					invoice_id: invoiceId,
					description: "Bulk licence",
					currency: "KES",
					...extra,
				},
			});

		const createLineItem = async (
			invoiceId: string,
			extra: LineItemPayload,
		) => {
			// SAFETY: valid createLine requests return an InvoiceItemsResponse body.
			return (await createLine(invoiceId, extra)) as {
				body: InvoiceItemsResponse;
			};
		};

		const updateLine = (lineId: string, body: LineItemPayload) =>
			send(updateInvoiceItemRoute, {
				params: { id: lineId },
				body,
			});

		const lineRows = async (invoiceId: string) =>
			(
				await kit.pool.query<{
					quantity: string;
					unit_amount: string;
					amount: string;
				}>(
					"select quantity::text, unit_amount::text, amount::text from invoice_line_items where invoice_id = $1 order by id",
					[stripPrefix(invoiceId)],
				)
			).rows;

		describe("unit_amount at the 32-bit boundary", () => {
			test("POST /invoice_line_items with unit_amount 2^31 is accepted and reads back as an integer", async () => {
				const invoice = await seedDraft();

				const result = await createLine(invoice.id, {
					quantity: 1,
					unit_amount: INT32_MAX + 1,
				});

				expect(result.status).toBe(201);
				expect(result.body).toMatchObject({
					unit_amount: INT32_MAX + 1,
					amount: INT32_MAX + 1,
				});
				expect(Number.isInteger(result.body.unit_amount)).toBe(true);
				expect((await lineRows(invoice.id))[0]?.unit_amount).toBe(
					String(INT32_MAX + 1),
				);
			});

			test("POST /invoice_line_items with unit_amount 2^31-1 creates the line", async () => {
				const invoice = await seedDraft();

				const result = await createLine(invoice.id, {
					quantity: 1,
					unit_amount: INT32_MAX,
				});

				expect(result.status).toBe(201);
				expect(result.body).toMatchObject({
					unit_amount: INT32_MAX,
					amount: INT32_MAX,
				});
			});

			test("PUT /invoice_line_items/{id} with unit_amount 2^31 is accepted and reads back as an integer", async () => {
				const invoice = await seedDraft();
				const line = await createLineItem(invoice.id, {
					quantity: 1,
					unit_amount: 1_000,
				});

				const result = await updateLine(line.body.id, {
					unit_amount: INT32_MAX + 1,
				});

				expect(result.status).toBe(200);
				expect(result.body).toMatchObject({
					unit_amount: INT32_MAX + 1,
					amount: INT32_MAX + 1,
				});
				expect(Number.isInteger(result.body.unit_amount)).toBe(true);
				expect((await lineRows(invoice.id))[0]?.unit_amount).toBe(
					String(INT32_MAX + 1),
				);
			});

			test("PUT /invoice_line_items/{id} with unit_amount 2^31-1 updates the line", async () => {
				const invoice = await seedDraft();
				const line = await createLineItem(invoice.id, {
					quantity: 1,
					unit_amount: 1_000,
				});

				const result = await updateLine(line.body.id, {
					unit_amount: INT32_MAX,
				});

				expect(result.status).toBe(200);
				expect(result.body).toMatchObject({
					unit_amount: INT32_MAX,
					amount: INT32_MAX,
				});
			});
		});

		describe("quantity × unit_amount above 2^53", () => {
			test("POST /invoice_line_items is a 400 and writes no line", async () => {
				const invoice = await seedDraft();

				const result = await createLine(invoice.id, {
					quantity: QUANTITY_FOR_2_POW_54,
					unit_amount: INT32_MAX,
				});

				expect(result.status).toBe(400);
				expect(result.body).toMatchObject({
					error: { code: "VALIDATION_ERROR" },
				});
				expect(await lineRows(invoice.id)).toEqual([]);
			});

			test("PUT with only quantity is a 400 when the stored unit_amount makes the product too large", async () => {
				const invoice = await seedDraft();
				const line = await createLineItem(invoice.id, {
					quantity: 1,
					unit_amount: INT32_MAX,
				});

				const result = await updateLine(line.body.id, {
					quantity: QUANTITY_FOR_2_POW_54,
				});

				expect(result.status).toBe(400);
				expect(await lineRows(invoice.id)).toEqual([
					{
						quantity: "1",
						unit_amount: String(INT32_MAX),
						amount: String(INT32_MAX),
					},
				]);
			});

			test("PUT with only unit_amount is a 400 when the stored quantity makes the product too large", async () => {
				const invoice = await seedDraft();
				const line = await createLineItem(invoice.id, {
					quantity: QUANTITY_FOR_2_POW_54,
					unit_amount: 1,
				});
				expect(line.body).toMatchObject({ amount: QUANTITY_FOR_2_POW_54 });

				const result = await updateLine(line.body.id, {
					unit_amount: INT32_MAX,
				});

				expect(result.status).toBe(400);
				expect((await lineRows(invoice.id))[0]?.unit_amount).toBe("1");
			});
		});

		test("a proration line above 2^31 is stored and read back as an integer", async () => {
			const customer = await seedCustomer();
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: "Bulk plan",
					type: Product.SERVICE,
				}),
			);
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: INT32_MAX,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});

			await kit.internalAdapter.updateSubscription(subscription.id, {
				items: [{ price_id: price.id, quantity: 4 }],
				proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
			});

			const { rows } = await kit.pool.query<{ id: string; amount: string }>(
				"select id::text, amount::text from invoice_line_items where invoice_id in (select id from invoices where subscription_id = $1) order by amount desc limit 1",
				[stripPrefix(subscription.id)],
			);
			const stored = Number(rows[0]?.amount);
			expect(stored).toBeGreaterThan(INT32_MAX);

			const read = await send(retrieveInvoiceItemRoute, {
				params: { id: `il_${rows[0]?.id}` },
			});
			expect(read.status).toBe(200);
			expect(read.body.amount).toBe(stored);
			expect(Number.isInteger(read.body.amount)).toBe(true);
		});
	},
);
