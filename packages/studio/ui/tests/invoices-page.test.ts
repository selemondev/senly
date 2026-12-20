import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConnectorClient } from "../src/lib/connector";
import { ConnectorError } from "../src/lib/connector";
import { createDomainClient, DomainLaneError } from "../src/lib/domain-client";
import { isStaleInvoiceWrite } from "../src/lib/domain-errors";
import { formatMoney } from "../src/lib/domain-format";
import {
	dueOrPaid,
	invoiceDueDate,
	invoicePastDue,
	invoiceTotalsRows,
	showsAmountDue,
} from "../src/routes/invoices/format";
import type { TotalsRow } from "../src/routes/invoices/format";
import {
	initialInvoicesSearch,
	invoiceQueryFromSearch,
	invoicesSearchSchema,
} from "../src/routes/invoices/search";

const PAIRING = { token: "tok-abcdef0123456789", port: 4983 };

const CONNECTOR: ConnectorClient = {
	id: "4983:tok-abcd",
	baseUrl: "http://127.0.0.1:4983",
	target: "http://127.0.0.1:4983",
	handshake: () => Promise.reject(new Error("the client never handshakes")),
};

const BASE = "http://127.0.0.1:4983/api/studio/domain";
const ID = "in_40060000-0003-4000-8000-0000005b8d83";
const LINE_ID = "il_18000003";
const CUSTOMER = "cus_40010000-0000-4000-8000-000000000004";

const INVOICE = {
	id: ID,
	number: "INV-1004",
	status: "DRAFT",
	draftLineCount: 1,
	customerId: CUSTOMER,
	customerName: "Amina Otieno",
	collectionMethod: "SEND_INVOICE",
	currency: "KES",
	total: 1_021_000,
	amountDue: 1_021_000,
	dueDate: null,
	paidAt: null,
	createdAt: "2026-06-01T00:00:00.000Z",
	subscriptionId: null,
	billingReason: null,
	attemptCount: 0,
	nextReminderAt: null,
	paymentIntent: null,
	accountNumber: null,
	testClock: null,
};

const LINE = {
	id: LINE_ID,
	description: "Hardware Reader",
	quantity: 1,
	unitAmount: 850_000,
	amount: 850_000,
	taxAmount: 136_000,
	discountAmount: 0,
	priceId: "price_40030000-0005-4000-8000-0000002dc6c5",
	periodStart: null,
	periodEnd: null,
};

type JsonValue =
	| string
	| number
	| boolean
	| null
	| readonly JsonValue[]
	| { readonly [key: string]: JsonValue };

const answer = (body: JsonValue, status = 200): Response =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

const stubFetch = (response: Response) => {
	const calls: [string, RequestInit][] = [];
	vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
		calls.push([url, init]);
		return Promise.resolve(response.clone());
	});
	return calls;
};

const onlyCall = (calls: [string, RequestInit][]): [string, RequestInit] => {
	expect(calls).toHaveLength(1);
	const [call] = calls;
	if (call === undefined) throw new Error("the client never called fetch");
	return call;
};

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("invoicesSearchSchema", () => {
	it("heals a hand-edited url to the first unfiltered page", () => {
		expect(
			invoicesSearchSchema.parse({
				limit: "7",
				status: "SENT",
				customer: "abc",
				number: `INV-${"9".repeat(17)}`,
			}),
		).toEqual(initialInvoicesSearch);
	});

	it("keeps the page, filters and number a shared link carries", () => {
		expect(
			invoicesSearchSchema.parse({
				limit: "50",
				starting_after: ID,
				page: "2",
				status: ["OPEN", "PAID"],
				order: "asc",
				customer: CUSTOMER,
				number: "INV-1003",
			}),
		).toEqual({
			limit: 50,
			starting_after: ID,
			page: 2,
			status: ["OPEN", "PAID"],
			order: "asc",
			customer: CUSTOMER,
			number: "INV-1003",
		});
	});

	it("reads a single status from a link shared before statuses could be combined", () => {
		expect(invoicesSearchSchema.parse({ status: "OPEN" }).status).toEqual([
			"OPEN",
		]);
	});
});

describe("invoiceQueryFromSearch", () => {
	it("trims the number and drops a blank one", () => {
		expect(
			invoiceQueryFromSearch({
				...initialInvoicesSearch,
				number: " INV-1004 ",
			}),
		).toMatchObject({ number: "INV-1004" });
		expect(
			invoiceQueryFromSearch({ ...initialInvoicesSearch, number: "   " }),
		).not.toHaveProperty("number");
	});

	it("sends status and customer only when the list is filtered by them", () => {
		const unfiltered = invoiceQueryFromSearch(initialInvoicesSearch);
		expect(unfiltered).not.toHaveProperty("status");
		expect(unfiltered).not.toHaveProperty("customer");
		expect(
			invoiceQueryFromSearch({
				...initialInvoicesSearch,
				status: ["DRAFT", "OPEN"],
				customer: CUSTOMER,
			}),
		).toMatchObject({ status: ["DRAFT", "OPEN"], customer: CUSTOMER });
	});

	it("asks for the oldest invoices first only when the list is sorted that way", () => {
		expect(invoiceQueryFromSearch(initialInvoicesSearch)).not.toHaveProperty(
			"order",
		);
		expect(
			invoiceQueryFromSearch({ ...initialInvoicesSearch, order: "asc" }),
		).toMatchObject({ order: "asc" });
	});
});

describe("domain client invoices", () => {
	it("lists through the invoices route with every filter encoded", async () => {
		const calls = stubFetch(answer({ data: [INVOICE], hasMore: false }));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(
			client.listInvoices({
				limit: 25,
				status: ["DRAFT"],
				customer: CUSTOMER,
				number: "INV-1004",
			}),
		).resolves.toMatchObject({
			data: [{ id: ID, draftLineCount: 1 }],
			hasMore: false,
		});

		const [url] = onlyCall(calls);
		const sent = new URL(url);
		expect(sent.pathname).toBe("/api/studio/domain/invoices");
		expect(Object.fromEntries(sent.searchParams)).toEqual({
			limit: "25",
			status: "DRAFT",
			customer: CUSTOMER,
			number: "INV-1004",
		});
	});

	it("posts each status action to its own path with no body", async () => {
		const client = createDomainClient(CONNECTOR, PAIRING);
		const actions = [
			[() => client.finalizeInvoice(ID), "finalize"],
			[() => client.voidInvoice(ID), "void"],
			[() => client.markInvoiceUncollectible(ID), "mark_uncollectible"],
		] as const;

		for (const [act, path] of actions) {
			const calls = stubFetch(answer({ ...INVOICE, status: "OPEN" }));
			await expect(act()).resolves.toMatchObject({ id: ID, status: "OPEN" });
			const [url, init] = onlyCall(calls);
			expect([url, init.method, init.body]).toEqual([
				`${BASE}/invoices/${ID}/${path}`,
				"POST",
				undefined,
			]);
			expect(init.headers).not.toHaveProperty("content-type");
		}
	});

	it("updates the invoice with a PUT on its path", async () => {
		const calls = stubFetch(answer({ ...INVOICE }));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await client.updateInvoice(ID, { description: "Q3" });

		const [url, init] = onlyCall(calls);
		expect([url, init.method, JSON.parse(String(init.body))]).toEqual([
			`${BASE}/invoices/${ID}`,
			"PUT",
			{ description: "Q3" },
		]);
	});

	it("adds a line under its invoice without naming the invoice in the body", async () => {
		const calls = stubFetch(answer(LINE, 201));
		const client = createDomainClient(CONNECTOR, PAIRING);
		const input = {
			description: "Hardware Reader",
			quantity: 1,
			unit_amount: 850_000,
			currency: "KES" as const,
			price_id: LINE.priceId,
		};

		await expect(client.createInvoiceLine(ID, input)).resolves.toEqual(LINE);

		const [url, init] = onlyCall(calls);
		expect([url, init.method, JSON.parse(String(init.body))]).toEqual([
			`${BASE}/invoices/${ID}/lines`,
			"POST",
			input,
		]);
	});

	it("edits and removes a line on the line's own path", async () => {
		const client = createDomainClient(CONNECTOR, PAIRING);

		const updated = stubFetch(answer({ ...LINE, quantity: 2 }));
		await client.updateInvoiceLine(ID, LINE_ID, { quantity: 2 });
		const [url, init] = onlyCall(updated);
		expect([url, init.method, JSON.parse(String(init.body))]).toEqual([
			`${BASE}/invoices/${ID}/lines/${LINE_ID}`,
			"PUT",
			{ quantity: 2 },
		]);

		const deleted = stubFetch(answer({ id: LINE_ID, deleted: true }));
		await expect(client.deleteInvoiceLine(ID, LINE_ID)).resolves.toEqual({
			id: LINE_ID,
			deleted: true,
		});
		const [deleteUrl, deleteInit] = onlyCall(deleted);
		expect([deleteUrl, deleteInit.method, deleteInit.body]).toEqual([
			`${BASE}/invoices/${ID}/lines/${LINE_ID}`,
			"DELETE",
			undefined,
		]);
	});

	it("turns an unknown_invoice 404 into a DomainLaneError", async () => {
		stubFetch(
			answer({ code: "unknown_invoice", message: "No such invoice." }, 404),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		const failure = await client.getInvoice(ID).catch((error) => error);
		expect(failure).toBeInstanceOf(DomainLaneError);
		expect(failure).toMatchObject({ code: "unknown_invoice", status: 404 });
	});
});

describe("isStaleInvoiceWrite", () => {
	it("reloads for a write the invoice's new state refused", () => {
		for (const code of [
			"invoice_has_no_lines",
			"invoice_not_draft",
			"invoice_status_changed",
			"unknown_invoice_line",
			"payment_in_progress",
		] as const) {
			expect(isStaleInvoiceWrite(new DomainLaneError(code, "x", 409))).toBe(
				true,
			);
		}
	});

	it("leaves every other failure to the toast alone", () => {
		expect(
			isStaleInvoiceWrite(new DomainLaneError("invalid_input", "x", 400)),
		).toBe(false);
		expect(isStaleInvoiceWrite(new ConnectorError("unreachable", "x"))).toBe(
			false,
		);
	});
});

describe("dueOrPaid", () => {
	const at = "2026-01-20T09:00:00.000Z";
	it("names a paid invoice's payment and an unpaid one's due date", () => {
		expect(
			dueOrPaid({
				status: "PAID",
				paidAt: at,
				dueDate: "2026-01-31T00:00:00.000Z",
			}),
		).toEqual({ prefix: "Paid", at });
		expect(dueOrPaid({ status: "OPEN", paidAt: null, dueDate: at })).toEqual({
			prefix: "Due",
			at,
		});
	});
	it("has nothing to say for a void or written-off invoice or a missing date", () => {
		expect(dueOrPaid({ status: "VOID", paidAt: null, dueDate: at })).toBeNull();
		expect(
			dueOrPaid({ status: "UNCOLLECTIBLE", paidAt: null, dueDate: at }),
		).toBeNull();
		expect(
			dueOrPaid({ status: "OPEN", paidAt: null, dueDate: null }),
		).toBeNull();
		expect(dueOrPaid({ status: "PAID", paidAt: null, dueDate: at })).toBeNull();
	});
});

describe("invoiceDueDate", () => {
	const at = "2026-01-20T09:00:00.000Z";
	it("gives a due date only while the invoice awaits payment", () => {
		expect(invoiceDueDate({ status: "DRAFT", dueDate: at })).toBe(at);
		expect(invoiceDueDate({ status: "OPEN", dueDate: at })).toBe(at);
		for (const status of ["PAID", "VOID", "UNCOLLECTIBLE"] as const) {
			expect(invoiceDueDate({ status, dueDate: at })).toBeNull();
		}
	});
});

describe("invoicePastDue", () => {
	const now = new Date("2026-10-01T12:00:00.000Z");
	const past = "2026-09-30T00:00:00.000Z";
	it("is true only for an open invoice whose due date has passed", () => {
		expect(invoicePastDue({ status: "OPEN", dueDate: past }, now)).toBe(true);
		expect(
			invoicePastDue(
				{ status: "OPEN", dueDate: "2026-10-30T00:00:00.000Z" },
				now,
			),
		).toBe(false);
		for (const status of ["DRAFT", "PAID", "VOID", "UNCOLLECTIBLE"] as const) {
			expect(invoicePastDue({ status, dueDate: past }, now)).toBe(false);
		}
	});
});

describe("showsAmountDue", () => {
	it("hides the amount due once nothing can be collected", () => {
		expect(showsAmountDue("OPEN")).toBe(true);
		expect(showsAmountDue("PAID")).toBe(false);
		expect(showsAmountDue("VOID")).toBe(false);
	});
});

describe("invoiceTotalsRows", () => {
	const base = {
		status: "OPEN" as const,
		subtotal: 1_000_000,
		tax: 160_000,
		discount: 0,
		total: 1_160_000,
		amountPaid: 0,
		amountDue: 1_160_000,
		balanceApplied: 0,
		currency: "KES",
	};
	const layout = (rows: TotalsRow[]) =>
		rows.map((row) => [row.label, row.emphasis, row.rule]);

	it("leaves out zero discount and payments, and stresses what is due", () => {
		expect(layout(invoiceTotalsRows(base))).toEqual([
			["Subtotal", false, false],
			["VAT", false, false],
			["Total", false, true],
			["Amount due", true, false],
		]);
	});
	it("stresses the total once nothing is left to collect", () => {
		const paid = {
			...base,
			status: "PAID" as const,
			amountPaid: 1_160_000,
			amountDue: 0,
		};
		expect(layout(invoiceTotalsRows(paid))).toEqual([
			["Subtotal", false, false],
			["VAT", false, false],
			["Total", true, true],
			["Amount paid", false, false],
		]);
	});
	it("shows a discount as money taken off", () => {
		const rows = invoiceTotalsRows({ ...base, discount: 100_000 });
		expect(rows.find((row) => row.label === "Discount")?.value).toBe(
			`\u2212${formatMoney(100_000, "KES")}`,
		);
	});
});
