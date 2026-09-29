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
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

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
		subscriptions: {
			update: refuse,
			cancel: refuse,
			pause: refuse,
			resume: refuse,
		},
		checkout: { sessions: { create: refuse, expire: refuse } },
		meters: { create: refuse, update: refuse, usage: refuse },
		meterEvents: { create: refuse },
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

	it("sends a line without a quantity as one unit", async () => {
		const { api, calls } = invoiceApi({
			"invoiceItems.create": async () => sdkLine,
		});

		await createInvoiceLine(api, INVOICE_ID, {
			description: "Setup",
			unit_amount: 5_000,
		});

		// `$api` validates the body but hands the route the raw one, so the
		// schema's default only reaches the SDK if the lane sends it.
		expect(calls[0]?.context.body).toMatchObject({ quantity: 1 });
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

	it("answers a write that happened even when naming its customer fails", async () => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const { api } = invoiceApi({
			"invoices.update": async () => sdkInvoice,
			"invoices.finalize": async () => sdkInvoice,
			"invoices.void": async () => sdkInvoice,
			"invoices.markUncollectible": async () => sdkInvoice,
		});
		const nameOf: CustomerNameOf = async () => {
			throw new StudioDomainError(
				"domain_unavailable",
				"the customer read failed",
			);
		};

		try {
			for (const [action, run] of [
				[
					"update",
					() => updateInvoice(api, INVOICE_ID, { description: "x" }, nameOf),
				],
				["finalize", () => finalizeInvoice(api, INVOICE_ID, nameOf)],
				["void", () => voidInvoice(api, INVOICE_ID, nameOf)],
				[
					"mark_uncollectible",
					() => markInvoiceUncollectible(api, INVOICE_ID, nameOf),
				],
			] as const) {
				expect(await run(), action).toMatchObject({
					id: INVOICE_ID,
					status: "DRAFT",
					customerName: null,
				});
			}
			expect(logged).toHaveBeenCalledWith(
				expect.stringContaining("the customer read failed"),
			);
		} finally {
			logged.mockRestore();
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
			expect(setup).toMatchObject({ quantity: 1, amount: 5_000, taxAmount: 0 });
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

			// One write at a time: started together, a later refusal would land
			// before its handler is attached and fail the run as unhandled.
			for (const write of [
				() =>
					updateInvoice(
						senly.$api,
						created.id,
						{ description: "Late" },
						nameOf,
					),
				() =>
					createInvoiceLine(senly.$api, created.id, {
						description: "Late",
						unit_amount: 1,
					}),
				() =>
					updateInvoiceLine(senly.$api, created.id, line.id, { quantity: 3 }),
				() => deleteInvoiceLine(senly.$api, created.id, line.id),
			]) {
				expect((await rejection(write())).code).toBe("invoice_not_draft");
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

			for (const write of [
				() => updateInvoiceLine(senly.$api, other.id, line.id, { quantity: 5 }),
				() => deleteInvoiceLine(senly.$api, other.id, line.id),
			]) {
				expect((await rejection(write())).code).toBe("unknown_invoice_line");
			}
			const rows = await kit.pool.query<{ quantity: number }>(
				`select quantity from invoice_line_items where invoice_id = $1`,
				[rowId(owner.id)],
			);
			expect(rows.rows).toEqual([{ quantity: 1 }]);
		});

		it("answers every write to an invoice that does not exist with unknown_invoice", async () => {
			const missing = "in_00000000-0000-4000-8000-000000000000";

			for (const [name, write] of [
				[
					"update",
					() =>
						updateInvoice(senly.$api, missing, { description: "x" }, nameOf),
				],
				["finalize", () => finalizeInvoice(senly.$api, missing, nameOf)],
				["void", () => voidInvoice(senly.$api, missing, nameOf)],
				[
					"mark_uncollectible",
					() => markInvoiceUncollectible(senly.$api, missing, nameOf),
				],
				[
					"line create",
					() =>
						createInvoiceLine(senly.$api, missing, {
							description: "Ghost",
							unit_amount: 100,
						}),
				],
			] as const) {
				expect((await rejection(write())).code, name).toBe("unknown_invoice");
			}
		});
	},
);
