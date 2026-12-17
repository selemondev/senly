import { Currency, EventsEnum, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import * as emitEvents from "@/core/api/utils/emit-events";
import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import type { InternalQueues } from "@/core/types/queues.interface";
import { partialFake } from "@/test-support/partial-fake";

import {
	billingAppUnavailable,
	type BillingApp,
	DIALECTS,
	startBillingApp,
} from "../discounts/billing-app";

type Invoice = {
	id: string;
	status: string;
	number: string | null;
	currency: string;
	subtotal: number;
	tax: number;
	discount: number;
	total: number;
	amount_due: number;
	lines: {
		id: string;
		price_id: string | null;
		description: string;
		quantity: number;
		unit_amount: number;
		amount: number;
		currency: string;
	}[];
};
type ApiFailure = { error: { code: string } };

const KES_1_500 = 150_000;
const KES_500 = 50_000;

const describeLive =
	billingAppUnavailable() === null ? describe : describe.skip;

describeLive.each(DIALECTS)("one-call invoice on %s", (dialect) => {
	let app: BillingApp;
	let kesPrice: string;
	let usdPrice: string;
	const emailJobs: { type: string; data: Record<string, string | number> }[] =
		[];
	let customerSeq = 0;
	let emailFailures = 0;

	const created = async <T>(
		path: string,
		body: Record<string, string | number>,
	): Promise<T> => {
		const result = await app.request<T>("POST", path, body);
		expect([200, 201], JSON.stringify(result.json)).toContain(result.status);
		return result.json;
	};

	const newCustomer = () => {
		customerSeq += 1;
		return created<{ id: string }>("/customers", {
			email: `one-call-${customerSeq}-${crypto.randomUUID().slice(0, 8)}@example.com`,
			first_name: "Amina",
			phone_number: `+2547${String(customerSeq).padStart(8, "0")}`,
		});
	};

	const eventTypes = async (objectIds: string[]) =>
		objectIds.length === 0
			? []
			: (
					await app.rows<{ type: string }>(
						`select type from events
						  where type like 'invoice%'
						    and object_id in (${objectIds.map(() => "?").join(", ")})`,
						objectIds,
					)
				)
					.map((row) => row.type)
					.sort();

	const invoiceEventTypes = (invoice: Invoice) =>
		eventTypes(
			[invoice.id, ...invoice.lines.map((line) => line.id)].map(stripPrefix),
		);

	const customerFootprint = async (customerId: string) => {
		const invoiceIds = (
			await app.rows<{ id: string }>(
				"select id from invoices where customer_id = ?",
				[stripPrefix(customerId)],
			)
		).map((row) => String(row.id));
		const lineIds =
			invoiceIds.length === 0
				? []
				: (
						await app.rows<{ id: string | number }>(
							`select id from invoice_line_items
							  where invoice_id in (${invoiceIds.map(() => "?").join(", ")})`,
							invoiceIds,
						)
					).map((row) => String(row.id));
		return {
			invoices: invoiceIds.length,
			lines: lineIds.length,
			events: (await eventTypes([...invoiceIds, ...lineIds])).length,
		};
	};

	const invoiceEventTotal = async () => {
		const types = [
			EventsEnum.INVOICE_CREATED,
			EventsEnum.INVOICE_ITEM_CREATED,
			EventsEnum.INVOICE_FINALIZED,
			EventsEnum.INVOICE_SENT,
		];
		const [row] = await app.rows<{ total: string | number }>(
			`select count(*) as total from events
			  where type in (${types.map(() => "?").join(", ")})`,
			types,
		);
		return Number(row?.total);
	};

	const lastDeadlock = async () => {
		if (dialect === "mysql") {
			const [row] = await app.rows<{ Status: string }>(
				"show engine innodb status",
			);
			const status = row?.Status ?? "";
			const start = status.indexOf("LATEST DETECTED DEADLOCK");
			return start === -1
				? ""
				: status.slice(start, status.indexOf("TRANSACTIONS\n", start));
		}
		const [row] = await app.rows<{ deadlocks: string | number }>(
			"select deadlocks from pg_stat_database where datname = current_database()",
		);
		return String(row?.deadlocks);
	};

	const oneCallBody = (customerId: string) => ({
		customer_id: customerId,
		currency: Currency.KES,
		collection_method: "SEND_INVOICE",
		days_until_due: 7,
		lines: [
			{ price_id: kesPrice },
			{ description: "Setup fee", unit_amount: KES_500 },
		],
		finalize: true,
		send: true,
	});

	beforeAll(async () => {
		app = await startBillingApp(dialect);
		const queues = app.context.internalQueues;
		if (!queues) throw new Error("The test app has no queues");
		queues.email = partialFake<NonNullable<InternalQueues["email"]>>({
			add: async (_name: string, job: (typeof emailJobs)[number]) => {
				if (emailFailures > 0) {
					emailFailures -= 1;
					throw new Error("Connection is closed.");
				}
				emailJobs.push(job);
				return {};
			},
		});

		const product = await created<{ id: string }>("/products", {
			name: "Pro plan",
			type: Product.SERVICE,
		});
		kesPrice = (
			await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: KES_1_500,
				currency: Currency.KES,
				type: Price.ONE_TIME,
			})
		).id;
		usdPrice = (
			await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: 1_200,
				currency: Currency.USD,
				type: Price.ONE_TIME,
			})
		).id;
	}, 300_000);

	afterAll(async () => {
		await app?.teardown();
	}, 120_000);

	it("creates, finalizes and sends a KES 2,000 invoice with a price line and an amount line in one call", async () => {
		const customer = await newCustomer();
		const emailsBefore = emailJobs.length;

		const result = await app.request<Invoice>(
			"POST",
			"/invoices",
			oneCallBody(customer.id),
		);

		expect(result.status, JSON.stringify(result.json)).toBe(201);
		const invoice = result.json;
		expect(invoice).toMatchObject({
			status: "OPEN",
			currency: Currency.KES,
			subtotal: KES_1_500 + KES_500,
			total: KES_1_500 + KES_500,
			amount_due: KES_1_500 + KES_500,
		});
		expect(invoice.number).toMatch(/^INV-\d{6}$/);
		expect(
			invoice.lines.map(({ description, quantity, unit_amount, currency }) => ({
				description,
				quantity,
				unit_amount,
				currency,
			})),
		).toEqual([
			{
				description: "Pro plan",
				quantity: 1,
				unit_amount: KES_1_500,
				currency: Currency.KES,
			},
			{
				description: "Setup fee",
				quantity: 1,
				unit_amount: KES_500,
				currency: Currency.KES,
			},
		]);
		expect(await invoiceEventTypes(invoice)).toEqual(
			[
				EventsEnum.INVOICE_CREATED,
				EventsEnum.INVOICE_FINALIZED,
				EventsEnum.INVOICE_ITEM_CREATED,
				EventsEnum.INVOICE_ITEM_CREATED,
				EventsEnum.INVOICE_SENT,
			].sort(),
		);
		const emails = emailJobs.slice(emailsBefore);
		expect(emails).toHaveLength(1);
		expect(emails[0]).toMatchObject({
			type: "invoice.finalized",
			data: {
				invoice_id: invoice.id,
				invoice_number: invoice.number,
				amount_due: KES_1_500 + KES_500,
				payment_link: expect.stringContaining("/pay/"),
			},
		});
		expect(
			invoice.subtotal + invoice.tax - invoice.discount === invoice.total,
		).toBe(true);
		expect(await checkLedgerConservation(app.context.adapter)).toEqual([]);
	}, 120_000);

	it("a retry with the same key returns the same invoice and creates nothing; another body under that key returns 422", async () => {
		const customer = await newCustomer();
		const key = crypto.randomUUID();
		const body = oneCallBody(customer.id);

		const first = await app.request<Invoice>("POST", "/invoices", body, key);
		expect(first.status, JSON.stringify(first.json)).toBe(201);
		const footprint = await customerFootprint(customer.id);
		const emails = emailJobs.length;

		const replay = await app.request<Invoice>("POST", "/invoices", body, key);
		const reuse = await app.request<ApiFailure>(
			"POST",
			"/invoices",
			{ ...body, lines: [{ description: "Setup fee", unit_amount: KES_500 }] },
			key,
		);

		expect(replay.status).toBe(201);
		expect(replay.json).toEqual(first.json);
		expect([reuse.status, reuse.json.error.code]).toEqual([
			422,
			"IDEMPOTENCY_KEY_REUSE",
		]);
		expect(await customerFootprint(customer.id)).toEqual(footprint);
		expect(footprint).toEqual({ invoices: 1, lines: 2, events: 5 });
		expect(emailJobs.length).toBe(emails);
	}, 120_000);

	it("a price with no KES amount, or a line in USD, returns 400 CURRENCY_MISMATCH and creates nothing", async () => {
		const customer = await newCustomer();
		const eventsBefore = await invoiceEventTotal();

		const usdPriceLine = await app.request<ApiFailure>("POST", "/invoices", {
			...oneCallBody(customer.id),
			lines: [
				{ description: "Setup fee", unit_amount: KES_500 },
				{ price_id: usdPrice },
			],
		});
		const usdLine = await app.request<ApiFailure>("POST", "/invoices", {
			...oneCallBody(customer.id),
			lines: [
				{ description: "Setup fee", unit_amount: KES_500 },
				{
					description: "Support",
					unit_amount: 1_200,
					currency: Currency.USD,
				},
			],
		});

		expect([
			[usdPriceLine.status, usdPriceLine.json.error.code],
			[usdLine.status, usdLine.json.error.code],
		]).toEqual([
			[400, "CURRENCY_MISMATCH"],
			[400, "CURRENCY_MISMATCH"],
		]);
		expect(await customerFootprint(customer.id)).toEqual({
			invoices: 0,
			lines: 0,
			events: 0,
		});
		expect(await invoiceEventTotal()).toBe(eventsBefore);
	}, 120_000);

	it("a finalize that fails after the lines are added rolls back the invoice, its lines and their events", async () => {
		const customer = await newCustomer();
		const emails = emailJobs.length;
		const eventsBefore = await invoiceEventTotal();
		const spy = vi
			.spyOn(app.context.internalAdapter, "finalizeInvoice")
			.mockRejectedValueOnce(new Error("finalize failed"));

		const failed = await app.request<ApiFailure>(
			"POST",
			"/invoices",
			oneCallBody(customer.id),
		);
		spy.mockRestore();
		const empty = await app.request<ApiFailure>("POST", "/invoices", {
			customer_id: customer.id,
			currency: Currency.KES,
			finalize: true,
		});

		expect(failed.status).toBe(500);
		expect([empty.status, empty.json.error.code]).toEqual([
			400,
			"INVOICE_NO_LINE_ITEMS",
		]);
		expect(await customerFootprint(customer.id)).toEqual({
			invoices: 0,
			lines: 0,
			events: 0,
		});
		expect(await invoiceEventTotal()).toBe(eventsBefore);
		expect(emailJobs.length).toBe(emails);
	}, 120_000);

	it("a SEND_INVOICE line of KES 1,500.50 makes finalize return 400 INVALID_AMOUNT and creates nothing", async () => {
		const customer = await newCustomer();
		const eventsBefore = await invoiceEventTotal();

		const result = await app.request<ApiFailure>("POST", "/invoices", {
			...oneCallBody(customer.id),
			lines: [{ description: "Consulting", unit_amount: 150_050 }],
		});

		expect([result.status, result.json.error.code]).toEqual([
			400,
			"INVALID_AMOUNT",
		]);
		expect(await customerFootprint(customer.id)).toEqual({
			invoices: 0,
			lines: 0,
			events: 0,
		});
		expect(await invoiceEventTotal()).toBe(eventsBefore);
	}, 120_000);

	it("two one-call requests for one customer at once both return 201 without a deadlock", async () => {
		const customer = await newCustomer();
		const deadlockBefore = await lastDeadlock();

		const results = await Promise.all(
			[1, 2].map(() =>
				app.request<Invoice>("POST", "/invoices", oneCallBody(customer.id)),
			),
		);

		expect(
			results.map((result) => [result.status, result.json.status]),
			JSON.stringify(results.map((result) => result.json)),
		).toEqual([
			[201, "OPEN"],
			[201, "OPEN"],
		]);
		expect(await lastDeadlock()).toBe(deadlockBefore);
		expect((await customerFootprint(customer.id)).invoices).toBe(2);
	}, 120_000);

	it("a request with lines and no Idempotency-Key returns 400 IDEMPOTENCY_KEY_REQUIRED", async () => {
		const customer = await newCustomer();

		const result = await app.request<ApiFailure>(
			"POST",
			"/invoices",
			oneCallBody(customer.id),
			null,
		);

		expect([result.status, result.json.error.code]).toEqual([
			400,
			"IDEMPOTENCY_KEY_REQUIRED",
		]);
		expect((await customerFootprint(customer.id)).invoices).toBe(0);
	}, 120_000);

	it("create without a key, add a line, finalize and send still work one call at a time, and send fires invoice.sent once", async () => {
		const customer = await newCustomer();

		const draft = await app.request<Invoice>(
			"POST",
			"/invoices",
			{
				customer_id: customer.id,
				currency: Currency.KES,
				collection_method: "SEND_INVOICE",
				days_until_due: 7,
			},
			null,
		);
		expect(draft.status, JSON.stringify(draft.json)).toBe(201);
		expect(draft.json).toMatchObject({ status: "DRAFT", lines: [] });
		await created("/invoice_line_items", {
			invoice_id: draft.json.id,
			description: "Consulting",
			currency: Currency.KES,
			unit_amount: KES_1_500,
		});
		const open = await created<Invoice>(
			`/invoices/${draft.json.id}/finalize`,
			{},
		);
		const sent = await app.request<Invoice>(
			"POST",
			`/invoices/${draft.json.id}/send`,
		);

		expect(open).toMatchObject({ status: "OPEN", total: KES_1_500 });
		expect(sent.status, JSON.stringify(sent.json)).toBe(200);
		expect(await invoiceEventTypes(open)).toEqual(
			[
				EventsEnum.INVOICE_CREATED,
				EventsEnum.INVOICE_FINALIZED,
				EventsEnum.INVOICE_ITEM_CREATED,
				EventsEnum.INVOICE_SENT,
			].sort(),
		);
	}, 120_000);

	it("an email that cannot be queued returns 503 with no invoice.sent, and a same-key retry returns the same invoice and queues one email", async () => {
		const customer = await newCustomer();
		const key = crypto.randomUUID();
		const body = oneCallBody(customer.id);
		const emails = emailJobs.length;
		emailFailures = 1;
		const emitted = vi.spyOn(emitEvents, "emitEvent");

		const failed = await app.request<ApiFailure>(
			"POST",
			"/invoices",
			body,
			key,
		);
		const emittedTypes = emitted.mock.calls.map(([, event]) => event.type);
		emitted.mockRestore();
		expect(emittedTypes).toContain("invoice.finalized");
		expect(emittedTypes).not.toContain("invoice.create_failed");
		const afterFailure = await customerFootprint(customer.id);
		const retried = await app.request<Invoice>("POST", "/invoices", body, key);
		const replayed = await app.request<Invoice>("POST", "/invoices", body, key);

		expect([failed.status, failed.json.error.code]).toEqual([
			503,
			"SERVICE_UNAVAILABLE",
		]);
		expect(afterFailure).toEqual({ invoices: 1, lines: 2, events: 4 });
		expect(retried.status, JSON.stringify(retried.json)).toBe(201);
		expect(retried.json.status).toBe("OPEN");
		expect(replayed.json).toEqual(retried.json);
		expect(await customerFootprint(customer.id)).toEqual({
			invoices: 1,
			lines: 2,
			events: 5,
		});
		expect(emailJobs.length - emails).toBe(1);
	}, 120_000);

	it("POST /invoices/:id/send that fails after queueing the email stores the failure, so a same-key retry sends no second email and no invoice.sent", async () => {
		const customer = await newCustomer();
		const open = await app.request<Invoice>("POST", "/invoices", {
			...oneCallBody(customer.id),
			send: false,
		});
		expect(open.status, JSON.stringify(open.json)).toBe(201);
		const key = crypto.randomUUID();
		const emails = emailJobs.length;
		const spy = vi
			.spyOn(app.context.internalAdapter, "createEvent")
			.mockRejectedValueOnce(new Error("event write failed"));

		const failed = await app.request<ApiFailure>(
			"POST",
			`/invoices/${open.json.id}/send`,
			undefined,
			key,
		);
		spy.mockRestore();
		const retried = await app.request<ApiFailure>(
			"POST",
			`/invoices/${open.json.id}/send`,
			undefined,
			key,
		);

		expect([failed.status, retried.status]).toEqual([500, 500]);
		expect(emailJobs.length - emails).toBe(1);
		expect(await invoiceEventTypes(open.json)).not.toContain(
			EventsEnum.INVOICE_SENT,
		);
	}, 120_000);

	it("bills the KES 1,500 Pro plan with the 10% SAVE10 discount in one call: KES 1,350 OPEN and sent", async () => {
		const customer = await newCustomer();
		const save10 = await created<{ id: string }>("/discounts", {
			code: `SAVE10${dialect.toUpperCase()}`,
			percent_off: 10,
		});

		const result = await app.request<Invoice>("POST", "/invoices", {
			...oneCallBody(customer.id),
			lines: [{ price_id: kesPrice, discount_id: save10.id }],
		});

		expect(result.status, JSON.stringify(result.json)).toBe(201);
		expect(result.json).toMatchObject({
			status: "OPEN",
			subtotal: KES_1_500,
			discount: 15_000,
			total: 135_000,
			amount_due: 135_000,
		});
		expect(result.json.lines.map((line) => line.description)).toEqual([
			"Pro plan",
		]);
		expect(await invoiceEventTypes(result.json)).toEqual(
			[
				EventsEnum.INVOICE_CREATED,
				EventsEnum.INVOICE_FINALIZED,
				EventsEnum.INVOICE_ITEM_CREATED,
				EventsEnum.INVOICE_SENT,
			].sort(),
		);
		expect(await checkLedgerConservation(app.context.adapter)).toEqual([]);
	}, 120_000);

	it("a fixed USD discount on a KES line returns 400 CURRENCY_MISMATCH and creates nothing", async () => {
		const customer = await newCustomer();
		const usdOff = await created<{ id: string }>("/discounts", {
			code: `USD5${dialect.toUpperCase()}`,
			amount_off: 500,
			currency: Currency.USD,
		});

		const result = await app.request<ApiFailure>("POST", "/invoices", {
			...oneCallBody(customer.id),
			lines: [{ price_id: kesPrice, discount_id: usdOff.id }],
		});

		expect([result.status, result.json.error.code]).toEqual([
			400,
			"CURRENCY_MISMATCH",
		]);
		expect(await customerFootprint(customer.id)).toEqual({
			invoices: 0,
			lines: 0,
			events: 0,
		});
	}, 120_000);
});
