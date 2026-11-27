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
import type { RateLimiters } from "@/core/types/redis";

const pass = createPaymentMiddleware(async () => ({}));
const rateLimiters = {
	read: pass,
	create: pass,
	update: pass,
	delete: pass,
} as unknown as RateLimiters;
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
const context = (methods: Partial<PaymentContext["internalAdapter"]>) =>
	({
		options: { version: "2026-11-26" },
		version: "2026-11-26",
		baseURL: "https://example.test",
		adapter: {
			transaction: async <R>(run: (trx: Record<string, never>) => Promise<R>) =>
				run({}),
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

describe("invoice item routes", () => {
	test("creates and forwards normalized invoice and price IDs", async () => {
		let received: unknown;
		const response = (await createInvoiceItem(rateLimiters)({
			body: {
				invoice_id: "in_01923f3a-7c2e-7000-8000-000000000001",
				price_id: "price_01923f3a-7c2e-7000-8000-000000000002",
				description: "Seats",
				quantity: 1,
				unit_amount: 10,
				currency: Currency.KES,
			},
			context: context({
				findPriceById: async () =>
					({
						id: "price_01923f3a-7c2e-7000-8000-000000000002",
						product_id: "prod_01923f3a-7c2e-7000-8000-000000000003",
						active: true,
						archived_at: null,
					}) as never,
				findProductById: async () => ({ active: true }) as never,
				createInvoiceItem: async (input) => {
					received = input;
					return result;
				},
			}),
			asResponse: true,
		})) as Response;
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
				return result as never;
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
				return result as never;
			},
			deleteInvoiceItem: async (id) => {
				expect(id).toBe("il_123");
				return { ...result, deleted: true as const };
			},
		});
		expect(
			(
				(await retrieveInvoiceItem(rateLimiters)({
					params: { id: "il_123" },
					context: ctx,
					asResponse: true,
				})) as Response
			).status,
		).toBe(200);
		expect(
			(
				(await updateInvoiceItem(rateLimiters)({
					params: { id: "il_123" },
					body: {
						description: "Seats, annual",
						currency: Currency.KES,
						invoice_period_start: null,
					},
					context: ctx,
					asResponse: true,
				})) as Response
			).status,
		).toBe(200);
		expect(
			(
				(await deleteInvoiceItem(rateLimiters)({
					params: { id: "il_123" },
					context: ctx,
					asResponse: true,
				})) as Response
			).status,
		).toBe(200);
		expect(updateId).toBe("il_123");
	});
	test("lists with public cursors and normalized filters", async () => {
		let received: unknown[] = [];
		const response = (await listInvoiceItems(rateLimiters)({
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
		})) as Response;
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
