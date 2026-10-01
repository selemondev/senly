/**
 * The invoice lane's own decisions, pure: which name an invoice row shows,
 * where `daysUntilDue` comes from when the SDK stores only a due date, the
 * seconds-to-ISO edge, and which lane code each SDK refusal becomes.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { toInvoiceDomainError } from "../src/lanes/domain/errors";
import {
	customerDisplayName,
	toInvoiceFull,
	toInvoiceLine,
	toInvoiceSummary,
} from "../src/lanes/domain/read";
import type { SdkCustomer, SdkInvoice } from "../src/lanes/domain/read";

const DAY = 86_400;
const CREATED = 1_700_000_000;

const customer: SdkCustomer = {
	id: "cus_0199a0a0-0000-7000-8000-000000000001",
	email: "ada@example.com",
	phone_number: "+254700000001",
	first_name: "Ada",
	last_name: "Lovelace",
	external_id: null,
	created_at: CREATED,
};

const draft: SdkInvoice = {
	id: "in_0199a0a0-0000-7000-8000-000000000002",
	number: "INV-0000ABCD",
	status: "DRAFT",
	customer_id: customer.id,
	subscription_id: null,
	collection_method: "SEND_INVOICE",
	currency: "KES",
	subtotal: 10_000,
	tax: 1_520,
	discount: 500,
	total: 11_020,
	amount_paid: 3_000,
	amount_due: 8_020,
	description: null,
	period: { start: null, end: null },
	due_date: CREATED + 14 * DAY,
	finalized_at: null,
	paid_at: null,
	voided_at: null,
	marked_uncollectible_at: null,
	created_at: CREATED,
};

/** An `ApiError` as a callable rejects with it, one link deep. */
const refusal = (
	statusCode: number,
	errorCode: string,
	message: string,
): Error =>
	Object.assign(new Error(message), {
		name: "ENDPOINT_ERROR",
		cause: Object.assign(new Error(message), { statusCode, errorCode }),
	});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("customerDisplayName", () => {
	it("prefers the name, then the email's local part, then the phone", () => {
		expect(customerDisplayName(customer)).toBe("Ada Lovelace");
		expect(customerDisplayName({ ...customer, last_name: null })).toBe("Ada");
		expect(
			customerDisplayName({ ...customer, first_name: null, last_name: "" }),
		).toBe("ada");
		expect(
			customerDisplayName({
				...customer,
				first_name: null,
				last_name: null,
				email: null,
			}),
		).toBe("+254700000001");
		expect(
			customerDisplayName({
				...customer,
				first_name: null,
				last_name: null,
				email: "",
				phone_number: "",
			}),
		).toBeNull();
	});
});

describe("toInvoiceFull", () => {
	it("reads a send-invoice draft's days until due back from its due date", () => {
		expect(toInvoiceFull(draft, "Ada Lovelace")).toMatchObject({
			customerName: "Ada Lovelace",
			subtotal: 10_000,
			tax: 1_520,
			discount: 500,
			total: 11_020,
			amountPaid: 3_000,
			amountDue: 8_020,
			daysUntilDue: 14,
			dueDate: "2023-11-28T22:13:20.000Z",
			createdAt: "2023-11-14T22:13:20.000Z",
		});
	});

	it("answers null days until due for anything but a send-invoice draft with a date", () => {
		const daysUntilDue = (invoice: SdkInvoice) =>
			toInvoiceFull(invoice, null).daysUntilDue;
		expect(
			daysUntilDue({ ...draft, collection_method: "CHARGE_AUTOMATICALLY" }),
		).toBeNull();
		expect(daysUntilDue({ ...draft, due_date: null })).toBeNull();
		expect(
			daysUntilDue({ ...draft, status: "OPEN", finalized_at: CREATED + DAY }),
		).toBeNull();
	});

	it("turns unix seconds into ISO strings and keeps nulls null", () => {
		expect(
			toInvoiceFull(
				{
					...draft,
					status: "VOID",
					period: { start: CREATED, end: null },
					finalized_at: CREATED + DAY,
					voided_at: CREATED + 2 * DAY,
				},
				null,
			),
		).toMatchObject({
			periodStart: "2023-11-14T22:13:20.000Z",
			periodEnd: null,
			finalizedAt: "2023-11-15T22:13:20.000Z",
			voidedAt: "2023-11-16T22:13:20.000Z",
			paidAt: null,
			markedUncollectibleAt: null,
		});
		expect(
			toInvoiceLine({
				id: "il_7",
				invoice_id: draft.id,
				price_id: null,
				description: "Setup",
				quantity: 2,
				unit_amount: 2_500,
				amount: 5_000,
				discount_amount: 250,
				tax_amount: 760,
				invoice_period_start: CREATED,
				invoice_period_end: null,
				created_at: CREATED,
			}),
		).toEqual({
			id: "il_7",
			description: "Setup",
			quantity: 2,
			unitAmount: 2_500,
			amount: 5_000,
			taxAmount: 760,
			discountAmount: 250,
			priceId: null,
			periodStart: "2023-11-14T22:13:20.000Z",
			periodEnd: null,
		});
	});
});

describe("toInvoiceSummary", () => {
	it("maps paid_at to an ISO paidAt, and null when unpaid", () => {
		expect(
			toInvoiceSummary(
				{ ...draft, status: "PAID", paid_at: CREATED + DAY },
				null,
			).paidAt,
		).toBe(new Date((CREATED + DAY) * 1000).toISOString());
		expect(toInvoiceSummary(draft, null).paidAt).toBeNull();
	});
});

describe("toInvoiceDomainError", () => {
	it("re-codes each invoice refusal and keeps the api's sentence", () => {
		const cases: Array<[number, string, string]> = [
			[404, "INVOICE_NOT_FOUND", "unknown_invoice"],
			[404, "INVOICE_ITEM_NOT_FOUND", "unknown_invoice_line"],
			[400, "INVOICE_NOT_DRAFT", "invoice_not_draft"],
			[409, "INVOICE_NOT_DRAFT", "invoice_not_draft"],
			[400, "INVOICE_NO_LINE_ITEMS", "invoice_has_no_lines"],
			[409, "INVALID_STATUS_TRANSITION", "invoice_status_changed"],
			[400, "INVALID_STATUS_TRANSITION", "invoice_status_changed"],
			[400, "INVOICE_ALREADY_FINALIZED", "invoice_status_changed"],
			[400, "INVOICE_ALREADY_PAID", "invoice_status_changed"],
			[400, "INVOICE_ALREADY_VOIDED", "invoice_status_changed"],
			[400, "INVOICE_ALREADY_UNCOLLECTIBLE", "invoice_status_changed"],
			[400, "INVOICE_NOT_FINALIZED", "invoice_status_changed"],
			[404, "PRICE_NOT_FOUND", "invalid_input"],
			[409, "PAYMENT_IN_PROGRESS", "payment_in_progress"],
			[400, "INVOICE_TOTAL_NEGATIVE", "invalid_input"],
		];
		for (const [status, sdkCode, laneCode] of cases) {
			const error = toInvoiceDomainError(
				refusal(status, sdkCode, `sentence for ${sdkCode}`),
			);
			expect(error.code, `${status} ${sdkCode}`).toBe(laneCode);
			expect(error.message, sdkCode).toBe(`sentence for ${sdkCode}`);
		}
	});

	it("lets one call site read a code its own way", () => {
		expect(
			toInvoiceDomainError(
				refusal(404, "INVOICE_ITEM_NOT_FOUND", "Invoice x not found"),
				{ INVOICE_ITEM_NOT_FOUND: "unknown_invoice" },
			).code,
		).toBe("unknown_invoice");
	});

	it("leaves a refusal it does not know to the shared translation", () => {
		expect(
			toInvoiceDomainError(
				refusal(404, "CUSTOMER_NOT_FOUND", "No customer found with id: 'x'"),
			).code,
		).toBe("unknown_customer");
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(toInvoiceDomainError(new Error("connection reset")).code).toBe(
			"write_failed",
		);
		expect(log).toHaveBeenCalledWith("studio domain lane: connection reset");
	});
});
