/**
 * The invoice additions to the domain lane's wire contract, as pure zod: the
 * id shapes (a line id is the SDK's row number, not a uuid), the list query's
 * round-trip and its number search, and the SDK write schemas the lane
 * validates against, with a line create's invoice id left to the path.
 */
import { describe, expect, it } from "vitest";

import {
	decodeInvoiceListQuery,
	encodeInvoiceListQuery,
	invoiceCreateInputSchema,
	invoiceIdSchema,
	invoiceLineCreateInputSchema,
	invoiceLineIdSchema,
	invoiceLineUpdateInputSchema,
	invoiceUpdateInputSchema,
} from "../src/lanes/domain/contract";

const INVOICE_ID = "in_01234567-89ab-cdef-0123-456789abcdef";
const OTHER_INVOICE_ID = "in_fedcba98-7654-3210-fedc-ba9876543210";
const CUSTOMER_ID = "cus_01234567-89ab-cdef-0123-456789abcdef";
const SUBSCRIPTION_ID = "sub_01234567-89ab-cdef-0123-456789abcdef";

describe("invoice ids", () => {
	it("accepts in_<uuid> and refuses another prefix or a bare uuid", () => {
		expect(invoiceIdSchema.safeParse(INVOICE_ID).success).toBe(true);
		expect(invoiceIdSchema.safeParse(CUSTOMER_ID).success).toBe(false);
		expect(
			invoiceIdSchema.safeParse("01234567-89ab-cdef-0123-456789abcdef").success,
		).toBe(false);
	});

	it("takes a line id as il_ and a row number, never a uuid or zero", () => {
		expect(invoiceLineIdSchema.safeParse("il_42").success).toBe(true);
		for (const id of [
			"il_0",
			"il_",
			"il_01234567-89ab-cdef-0123-456789abcdef",
			"42",
		]) {
			expect(invoiceLineIdSchema.safeParse(id).success, id).toBe(false);
		}
	});
});

describe("invoice list query", () => {
	it("decodes every filter and upper-cases the trimmed number", () => {
		const parsed = decodeInvoiceListQuery(
			new URLSearchParams(
				`status=OPEN&customer=${CUSTOMER_ID}&subscription=${SUBSCRIPTION_ID}&number=%20inv-1001%20`,
			),
		);
		expect(parsed.success).toBe(true);
		expect(parsed.data).toEqual({
			limit: 50,
			status: "OPEN",
			customer: CUSTOMER_ID,
			subscription: SUBSCRIPTION_ID,
			number: "INV-1001",
		});
	});

	it("refuses an unknown status, a blank or overlong number and a wrong id", () => {
		for (const query of [
			"status=PENDING",
			"number=%20%20",
			`number=${"9".repeat(21)}`,
			`customer=${INVOICE_ID}`,
			`subscription=${CUSTOMER_ID}`,
		]) {
			expect(
				decodeInvoiceListQuery(new URLSearchParams(query)).success,
				query,
			).toBe(false);
		}
	});

	it("refuses both cursors at once", () => {
		const parsed = decodeInvoiceListQuery(
			new URLSearchParams(
				`starting_after=${INVOICE_ID}&ending_before=${OTHER_INVOICE_ID}`,
			),
		);
		expect(parsed.success).toBe(false);
		expect(parsed.error?.issues[0]?.message).toContain("mutually exclusive");
	});

	it("round-trips every field through encode and decode", () => {
		const query = {
			limit: 50,
			startingAfter: INVOICE_ID,
			status: "DRAFT" as const,
			customer: CUSTOMER_ID,
			subscription: SUBSCRIPTION_ID,
			number: "INV-1001",
		};
		const parsed = decodeInvoiceListQuery(
			new URLSearchParams(encodeInvoiceListQuery(query)),
		);
		expect(parsed.success).toBe(true);
		expect(parsed.data).toEqual(query);
	});
});

describe("invoice write inputs", () => {
	it("needs days_until_due for a send-invoice draft, as the SDK does", () => {
		expect(
			invoiceCreateInputSchema.safeParse({
				customer_id: CUSTOMER_ID,
				collection_method: "SEND_INVOICE",
			}).success,
		).toBe(false);
		expect(
			invoiceCreateInputSchema.safeParse({
				customer_id: CUSTOMER_ID,
				collection_method: "SEND_INVOICE",
				days_until_due: 14,
			}).success,
		).toBe(true);
		expect(
			invoiceCreateInputSchema.parse({ customer_id: CUSTOMER_ID })
				.collection_method,
		).toBe("CHARGE_AUTOMATICALLY");
	});

	it("refuses an invoice or line update that changes nothing", () => {
		expect(invoiceUpdateInputSchema.safeParse({}).success).toBe(false);
		expect(
			invoiceUpdateInputSchema.safeParse({ description: "Retainer" }).success,
		).toBe(true);
		expect(invoiceLineUpdateInputSchema.safeParse({}).success).toBe(false);
		expect(
			invoiceLineUpdateInputSchema.safeParse({ quantity: 2 }).success,
		).toBe(true);
	});

	it("drops a line create's invoice id, which the path supplies", () => {
		expect(
			invoiceLineCreateInputSchema.parse({
				invoice_id: OTHER_INVOICE_ID,
				description: "Setup",
				unit_amount: 5_000,
			}),
		).toEqual({
			description: "Setup",
			quantity: 1,
			unit_amount: 5_000,
			currency: "KES",
		});
	});

	it("holds a line to the SDK's field rules", () => {
		for (const line of [
			{ description: "", unit_amount: 1 },
			{ description: "Setup", unit_amount: -1 },
			{ description: "Setup", unit_amount: 1.5 },
			{ description: "Setup", unit_amount: 1, quantity: 0 },
		]) {
			expect(
				invoiceLineCreateInputSchema.safeParse(line).success,
				JSON.stringify(line),
			).toBe(false);
		}
	});
});
