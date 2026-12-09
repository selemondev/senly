import { ApiError, EndpointError } from "@senly/errors";
import { CollectionMethod, Currency, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import type { RateLimitResult } from "@/core/api/middlewares/rate-limit";
import {
	createInvoiceItem,
	deleteInvoiceItem,
	updateInvoiceItem,
} from "@/core/api/routes/invoice-items/index";
import { updateInvoice } from "@/core/api/routes/invoices/index";
import type { UnknownRecord } from "@/core/db/adapters/internal/adapter-types";
import { stripPrefix } from "@/core/db/utils";
import type {
	InvoiceItemDeleteResponse,
	InvoiceItemsResponse,
	InvoiceResponse,
} from "@/core/schemas";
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
const passthrough = createPaymentMiddleware(
	async (): Promise<RateLimitResult> => ({}),
);
const rateLimiters: RateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
	validate: passthrough,
};

const expectApiError = async <T>(
	operation: () => Promise<T>,
): Promise<ApiError> => {
	try {
		await operation();
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		expect(cause).toBeInstanceOf(ApiError);
		if (!(cause instanceof ApiError)) {
			throw new Error("Expected ApiError");
		}
		return cause;
	}
	throw new Error("Expected ApiError");
};

describe.skipIf(skip !== null)("draft invoices (real PostgreSQL)", () => {
	let kit: TestDatabase;
	let context: PaymentContext;
	const emittedEvents: Array<{ type?: string }> = [];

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
			runtimeEvents: {
				emit: <T>(value: T) => {
					// SAFETY: runtimeEvents.emit is called with event payloads that may carry a type field.
					emittedEvents.push(value as { type?: string });
					return value;
				},
			},
			requestId: "draft-invoice-test",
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

	const invoke = async <T>(
		endpoint: DirectEndpoint,
		input: {
			method: "POST" | "PUT" | "DELETE";
			body?: UnknownRecord;
			params?: Record<string, string>;
		},
	): Promise<T> => {
		// SAFETY: passing asResponse: true makes the better-call endpoint resolve to a Response.
		const response = (await endpoint({
			...input,
			context,
			request: new Request("https://merchant.example.com", {
				method: input.method,
			}),
			asResponse: true,
		})) as Response;
		// SAFETY: the route returns JSON matching the caller's expected response type T.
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
			phone_number: `+2547${String(seq).padStart(8, "0")}`,
		});
		return kit.internalAdapter.createInvoice({
			currency: "KES",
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

	const createLine = (body: UnknownRecord) => {
		// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with DirectEndpointInput.
		const endpoint = createInvoiceItem(rateLimiters) as DirectEndpoint;
		return invoke<InvoiceItemsResponse>(endpoint, {
			method: "POST",
			body: { currency: Currency.KES, ...body },
		});
	};
	const updateLine = (id: string, body: UnknownRecord) => {
		// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with DirectEndpointInput.
		const endpoint = updateInvoiceItem(rateLimiters) as DirectEndpoint;
		return invoke<InvoiceItemsResponse>(endpoint, {
			method: "PUT",
			params: { id },
			body,
		});
	};
	const deleteLine = (id: string) => {
		// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with DirectEndpointInput.
		const endpoint = deleteInvoiceItem(rateLimiters) as DirectEndpoint;
		return invoke<InvoiceItemDeleteResponse>(endpoint, {
			method: "DELETE",
			params: { id },
		});
	};

	const totalsOf = async (invoiceId: string) => {
		const invoice = await kit.internalAdapter.findInvoiceById(invoiceId);
		if (!invoice) throw new Error(`invoice ${invoiceId} is gone`);
		const { subtotal, tax, discount, total, amount_due } = invoice;
		return { subtotal, tax, discount, total, amount_due };
	};

	test("taxes a price-linked line at its product's VAT rate, rounding half up", async () => {
		const invoice = await seedDraft();
		const price = await seedPrice(16, 999);

		const line = await createLine({
			invoice_id: invoice.id,
			price_id: price.id,
			description: "Seats",
			quantity: 3,
			unit_amount: 999,
		});

		expect(line).toMatchObject({
			price_id: price.id,
			amount: 2_997,
			tax_amount: 480,
		});
		expect(await totalsOf(invoice.id)).toEqual({
			subtotal: 2_997,
			tax: 480,
			discount: 0,
			total: 3_477,
			amount_due: 3_477,
		});
	});

	test("rounds the VAT of several lines at one rate once per invoice and spreads it over the lines", async () => {
		const invoice = await seedDraft();
		const price = await seedPrice(16, 103);
		const lines: InvoiceItemsResponse[] = [];
		for (const description of ["Seat A", "Seat B", "Seat C"]) {
			lines.push(
				await createLine({
					invoice_id: invoice.id,
					price_id: price.id,
					description,
					quantity: 1,
					unit_amount: 103,
				}),
			);
		}
		const lineTaxes = async () => {
			const { rows } = await kit.pool.query<{ tax_amount: number }>(
				"select tax_amount::int from invoice_line_items where invoice_id = $1 order by description",
				[stripPrefix(invoice.id)],
			);
			return rows.map((row) => row.tax_amount);
		};

		expect(await totalsOf(invoice.id)).toMatchObject({
			subtotal: 309,
			tax: 49,
			total: 358,
		});
		expect(await lineTaxes()).toEqual([17, 16, 16]);

		await deleteLine(lines[0]!.id);

		expect(await totalsOf(invoice.id)).toMatchObject({
			subtotal: 206,
			tax: 33,
			total: 239,
		});
		expect(await lineTaxes()).toEqual([17, 16]);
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
		const invoice = await seedDraft({
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 30,
		});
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

		const writes: Array<
			() => Promise<InvoiceItemsResponse | InvoiceItemDeleteResponse>
		> = [
			() =>
				createLine({
					invoice_id: invoice.id,
					description: "Late fee",
					quantity: 1,
					unit_amount: 700,
				}),
			() => updateLine(line.id, { quantity: 5 }),
			() => deleteLine(line.id),
		];
		for (const write of writes) {
			const error = await expectApiError(write);
			expect(error.errorCode).toBe("INVOICE_NOT_DRAFT");
			expect(Number(error.statusCode)).toBe(409);
		}

		expect(await totalsOf(invoice.id)).toEqual(before);
		expect(
			await kit.internalAdapter.findInvoiceItemById(line.id),
		).toMatchObject({ quantity: 1, amount: 1_000, tax_amount: 160 });
	});

	test("answers INVOICE_ITEM_NOT_FOUND when updating or deleting a line that does not exist", async () => {
		const writes: Array<
			() => Promise<InvoiceItemsResponse | InvoiceItemDeleteResponse>
		> = [
			() => updateLine("il_999999", { quantity: 2 }),
			() => deleteLine("il_999999"),
		];
		for (const write of writes) {
			const error = await expectApiError(write);
			expect(error.errorCode).toBe("INVOICE_ITEM_NOT_FOUND");
			expect(Number(error.statusCode)).toBe(404);
		}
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

	const storeLineMoney = (
		lineId: string,
		money: { amount?: number; discount_amount?: number; tax_amount?: number },
	) =>
		kit.pool.query(
			`update invoice_line_items
			 set amount = coalesce($2, amount),
			     discount_amount = coalesce($3, discount_amount),
			     tax_amount = coalesce($4, tax_amount)
			 where id = $1`,
			[
				lineId.replace(/^il_/, ""),
				money.amount ?? null,
				money.discount_amount ?? null,
				money.tax_amount ?? null,
			],
		);

	test("never taxes a discounted line below zero when it is repriced under its discount", async () => {
		const invoice = await seedDraft();
		const price = await seedPrice(16, 1_000);
		const line = await createLine({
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
			unit_amount: 1_000,
		});
		await storeLineMoney(line.id, { discount_amount: 300, tax_amount: 112 });

		const repriced = await updateLine(line.id, { unit_amount: 200 });

		expect(repriced).toMatchObject({
			amount: 200,
			discount_amount: 300,
			tax_amount: 0,
		});
		expect(await totalsOf(invoice.id)).toEqual({
			subtotal: 1_200,
			tax: 0,
			discount: 300,
			total: 900,
			amount_due: 900,
		});
	});

	test("rejects an update to a price that does not exist and leaves the line and totals alone", async () => {
		const invoice = await seedDraft();
		const price = await seedPrice(16, 1_000);
		const line = await createLine({
			invoice_id: invoice.id,
			price_id: price.id,
			description: "Seats",
			quantity: 1,
			unit_amount: 1_000,
		});
		const before = await totalsOf(invoice.id);

		const error = await expectApiError(() =>
			updateLine(line.id, {
				price_id: `price_${crypto.randomUUID()}`,
				quantity: 3,
			}),
		);

		expect(error.errorCode).toBe("PRICE_NOT_FOUND");
		expect(Number(error.statusCode)).toBe(404);
		expect(
			await kit.internalAdapter.findInvoiceItemById(line.id),
		).toMatchObject({
			price_id: price.id,
			quantity: 1,
			amount: 1_000,
			tax_amount: 160,
		});
		expect(await totalsOf(invoice.id)).toEqual(before);
	});

	test("keeps a line's money when only its description changes", async () => {
		const invoice = await seedDraft();
		const price = await seedPrice(16, 100);
		const line = await createLine({
			invoice_id: invoice.id,
			price_id: price.id,
			description: "API calls",
			quantity: 5,
			unit_amount: 100,
		});
		await storeLineMoney(line.id, { amount: 0, tax_amount: 7 });

		const renamed = await updateLine(line.id, {
			description: "API calls, September",
		});

		expect(renamed).toMatchObject({
			description: "API calls, September",
			quantity: 5,
			amount: 0,
			tax_amount: 7,
		});
		expect(await totalsOf(invoice.id)).toEqual({
			subtotal: 0,
			tax: 7,
			discount: 0,
			total: 7,
			amount_due: 7,
		});
	});

	test("refuses to reprice a discounted line below its discount and leaves the line and totals alone", async () => {
		const invoice = await seedDraft();
		const price = await seedPrice(16, 1_000);
		const line = await createLine({
			invoice_id: invoice.id,
			price_id: price.id,
			description: "Plan",
			quantity: 1,
			unit_amount: 1_000,
		});
		await storeLineMoney(line.id, { discount_amount: 500, tax_amount: 80 });
		await updateLine(line.id, { description: "Plan, September" });
		const before = await totalsOf(invoice.id);
		expect(before).toEqual({
			subtotal: 1_000,
			tax: 80,
			discount: 500,
			total: 580,
			amount_due: 580,
		});

		const error = await expectApiError(() =>
			updateLine(line.id, { unit_amount: 400 }),
		);

		expect(error.errorCode).toBe("INVOICE_TOTAL_NEGATIVE");
		expect(Number(error.statusCode)).toBe(400);
		expect(
			await kit.internalAdapter.findInvoiceItemById(line.id),
		).toMatchObject({
			unit_amount: 1_000,
			amount: 1_000,
			discount_amount: 500,
			tax_amount: 80,
		});
		expect(await totalsOf(invoice.id)).toEqual(before);
	});

	test("refuses to delete the line that keeps a credit line's invoice above zero", async () => {
		const invoice = await seedDraft();
		const charge = await createLine({
			invoice_id: invoice.id,
			description: "Plan",
			quantity: 1,
			unit_amount: 1_000,
		});
		const credit = await createLine({
			invoice_id: invoice.id,
			description: "Proration credit",
			quantity: 1,
			unit_amount: 1,
		});
		await storeLineMoney(credit.id, { amount: -300 });
		await updateLine(credit.id, { description: "Proration credit, September" });
		const before = await totalsOf(invoice.id);
		expect(before).toMatchObject({
			subtotal: 700,
			total: 700,
			amount_due: 700,
		});

		const error = await expectApiError(() => deleteLine(charge.id));

		expect(error.errorCode).toBe("INVOICE_TOTAL_NEGATIVE");
		expect(Number(error.statusCode)).toBe(400);
		expect(
			await kit.internalAdapter.findInvoiceItemById(charge.id),
		).toMatchObject({ amount: 1_000 });
		expect(await totalsOf(invoice.id)).toEqual(before);
		const { rows } = await kit.pool.query(
			"select 1 from events where type = 'invoice_item.deleted' and object_id = $1",
			[stripPrefix(charge.id)],
		);
		expect(rows).toEqual([]);
	});

	test("update turns days_until_due into a due date counted from creation", async () => {
		const DAY = 24 * 60 * 60;
		const sendInvoice = await seedDraft({
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 30,
		});

		// SAFETY: createPaymentEndpoint returns a better-call endpoint callable with DirectEndpointInput.
		const updateInvoiceEndpoint = updateInvoice(rateLimiters) as DirectEndpoint;
		const shortened = await invoke<InvoiceResponse>(updateInvoiceEndpoint, {
			method: "PUT",
			params: { id: sendInvoice.id },
			body: { days_until_due: 7 },
		});
		expect(shortened.due_date).toBe(sendInvoice.created_at + 7 * DAY);

		const autoInvoice = await seedDraft();
		expect(autoInvoice.due_date).toBeNull();
		const switched = await invoke<InvoiceResponse>(updateInvoiceEndpoint, {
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
			data: {
				invoice_item: InvoiceItemsResponse | InvoiceItemDeleteResponse;
				previous_attributes?: Partial<InvoiceItemsResponse>;
			};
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
			emittedEvents.flatMap(({ type }) =>
				type?.startsWith("invoice_item.") ? [type] : [],
			),
		).toEqual([
			"invoice_item.created",
			"invoice_item.updated",
			"invoice_item.deleted",
		]);
	});

	test("diffs an update against the line another writer committed while it waited for the invoice lock", async () => {
		const invoice = await seedDraft();
		const price = await seedPrice(16, 1_000);
		const line = await createLine({
			invoice_id: invoice.id,
			price_id: price.id,
			description: "Seats",
			quantity: 1,
			unit_amount: 1_000,
		});
		const lineKey = stripPrefix(line.id);

		const rival = await kit.pool.connect();
		try {
			await rival.query("begin");
			await rival.query(
				"update invoices set updated_at = now() where id = $1",
				[stripPrefix(invoice.id)],
			);
			const pending = updateLine(line.id, { quantity: 5 });
			await vi.waitFor(
				async () => {
					const { rows } = await kit.pool.query<{ waiting: number }>(
						"select count(*)::int as waiting from pg_locks l join pg_stat_activity a on a.pid = l.pid where not l.granted and a.datname = current_database()",
					);
					expect(rows[0]?.waiting).toBeGreaterThan(0);
				},
				{ timeout: 5_000 },
			);
			await rival.query(
				"update invoice_line_items set quantity = 3, amount = 3000, tax_amount = 480 where id = $1",
				[lineKey],
			);
			await rival.query("commit");
			await pending;
		} catch (error) {
			rival.release(true);
			throw error;
		}
		rival.release();

		const { rows: events } = await kit.pool.query<{
			data: { previous_attributes: Record<string, number> };
		}>(
			"select data from events where type = 'invoice_item.updated' and object_id = $1",
			[lineKey],
		);
		expect(events.map((row) => row.data.previous_attributes)).toEqual([
			{ quantity: 3, amount: 3_000, tax_amount: 480 },
		]);
		const { rows: audits } = await kit.pool.query<{
			changes: { before: Record<string, number> };
		}>(
			"select changes from audit_logs where action = 'UPDATE' and object_type = 'invoice_item' and object_id = $1",
			[lineKey],
		);
		expect(audits.map((row) => row.changes.before)).toEqual([
			{ quantity: 3, amount: 3_000, tax_amount: 480 },
		]);
	});
});
