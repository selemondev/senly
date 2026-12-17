import { Currency } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	createInvoiceItem,
	deleteInvoiceItem,
	listInvoiceItems,
	retrieveInvoiceItem,
	updateInvoiceItem,
} from "@/core/api/routes/invoice-items/index";
import type { InvoiceItemCreateRequest } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { DBTransactionAdapter } from "@/core/types/db/adapter";
import type { RateLimiters } from "@/core/types/redis";
import { type Fake, partialFake } from "@/test-support/partial-fake";

const pass = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: pass,
	create: pass,
	update: pass,
	delete: pass,
});
const result = {
	id: "il_123",
	object: "invoice_item" as const,
	invoice_id: "in_01923f3a-7c2e-7000-8000-000000000001",
	price_id: "price_01923f3a-7c2e-7000-8000-000000000002",
	discount_id: null,
	description: "Seats",
	quantity: 1,
	unit_amount: 10,
	amount: 10,
	discount_amount: 0,
	tax_amount: 0,
	currency: Currency.KES,
	invoice_period_start: null,
	invoice_period_end: null,
	metadata: {},
	created_at: 1,
};
const context = (methods: Fake<PaymentContext["internalAdapter"]>) =>
	partialFake<PaymentContext>({
		options: { version: "2026-11-26" },
		version: "2026-11-26",
		baseURL: "https://example.test",
		adapter: {
			transaction: async (run) => run(partialFake<DBTransactionAdapter>({})),
		},
		internalAdapter: {
			createEvent: async (input) => ({
				id: "evt_1",
				object_type: null,
				object_id: null,
				...input,
			}),
			createAuditLog: async () => ({}),
			findWebhookDeliveriesByEvent: async () => [],
			...methods,
		},
		runtimeEvents: { emit: <T>(event: T) => event },
	});

// STRUCTURAL: asserts that a route invoked with asResponse: true returned a Response.
const requireResponse = (value: unknown): Response => {
	if (!(value instanceof Response)) {
		throw new Error("Expected Response");
	}
	return value;
};

describe("invoice item routes", () => {
	test("creates and forwards normalized invoice and price IDs", async () => {
		let received: unknown;
		const response = requireResponse(
			await createInvoiceItem(rateLimiters)({
				body: {
					invoice_id: "in_01923f3a-7c2e-7000-8000-000000000001",
					price_id: "price_01923f3a-7c2e-7000-8000-000000000002",
					description: "Seats",
					quantity: 1,
					unit_amount: 10,
					currency: Currency.KES,
				},
				context: context({
					findPriceById: async () => ({
						id: "price_01923f3a-7c2e-7000-8000-000000000002",
						product_id: "prod_01923f3a-7c2e-7000-8000-000000000003",
						active: true,
						archived_at: null,
					}),
					findProductById: async () => ({ active: true }),
					createInvoiceItem: async (input) => {
						received = input;
						return result;
					},
				}),
				asResponse: true,
			}),
		);
		expect(response.status).toBe(201);
		expect(received).toMatchObject({
			invoice_id: "01923f3a-7c2e-7000-8000-000000000001",
			price_id: "01923f3a-7c2e-7000-8000-000000000002",
		});
	});
	test("a line without a quantity is written as one unit", async () => {
		let received: unknown;
		await createInvoiceItem(rateLimiters)({
			// SAFETY: the schema defaults quantity; the endpoint types the parsed body.
			body: {
				invoice_id: "in_01923f3a-7c2e-7000-8000-000000000001",
				description: "Setup",
				unit_amount: 10,
				currency: Currency.KES,
			} as InvoiceItemCreateRequest,
			context: context({
				createInvoiceItem: async (input) => {
					received = input;
					return result;
				},
			}),
			asResponse: true,
		});
		expect(received).toMatchObject({ quantity: 1, unit_amount: 10 });
	});
	test("retrieves, updates, and deletes using public IDs", async () => {
		let updateId = "";
		const ctx = context({
			findInvoiceItemById: async (id) => {
				expect(id).toBe("il_123");
				return result;
			},
			lockInvoiceItem: async (id) => {
				expect(id).toBe("il_123");
				return result;
			},
			updateInvoiceItem: async (id, input) => {
				updateId = id;
				expect(input).toMatchObject({
					currency: "KES",
					invoice_period_start: null,
				});
				return result;
			},
			deleteInvoiceItem: async (id) => {
				expect(id).toBe("il_123");
				return { ...result, deleted: true as const };
			},
		});
		expect(
			requireResponse(
				await retrieveInvoiceItem(rateLimiters)({
					params: { id: "il_123" },
					context: ctx,
					asResponse: true,
				}),
			).status,
		).toBe(200);
		expect(
			requireResponse(
				await updateInvoiceItem(rateLimiters)({
					params: { id: "il_123" },
					body: {
						description: "Seats, annual",
						currency: Currency.KES,
						invoice_period_start: null,
					},
					context: ctx,
					asResponse: true,
				}),
			).status,
		).toBe(200);
		expect(
			requireResponse(
				await deleteInvoiceItem(rateLimiters)({
					params: { id: "il_123" },
					context: ctx,
					asResponse: true,
				}),
			).status,
		).toBe(200);
		expect(updateId).toBe("il_123");
	});
	test("lists with public cursors and normalized filters", async () => {
		let received: unknown[] = [];
		const response = requireResponse(
			await listInvoiceItems(rateLimiters)({
				query: {
					limit: 2,
					starting_after: "il_123",
					invoice_id: "in_01923f3a-7c2e-7000-8000-000000000001",
				},
				context: context({
					listInvoiceItems: async (...args) => {
						received = args;
						return {
							object: "list",
							data: [],
							has_more: false,
						};
					},
				}),
				asResponse: true,
			}),
		);
		expect(response.status).toBe(200);
		expect(received).toEqual([
			2,
			"il_123",
			undefined,
			{
				invoice_id: "01923f3a-7c2e-7000-8000-000000000001",
				price_id: undefined,
			},
		]);
	});
});
