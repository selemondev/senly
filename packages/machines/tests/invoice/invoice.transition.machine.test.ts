import { ApiError } from "@senly/errors";
import { InvoiceStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";

import {
	canTransitionInvoice,
	transitionInvoice,
} from "../../src/invoice/invoice.transition.machine.js";

describe("transitionInvoice", () => {
	it("returns the new status for a valid transition", () => {
		expect(transitionInvoice(InvoiceStatus.DRAFT, { type: "FINALIZE" })).toBe(
			InvoiceStatus.OPEN,
		);
		expect(transitionInvoice(InvoiceStatus.OPEN, { type: "PAY" })).toBe(
			InvoiceStatus.PAID,
		);
	});

	it("throws the mapped error code for an invalid transition", () => {
		try {
			transitionInvoice(InvoiceStatus.PAID, { type: "PAY" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (error instanceof ApiError) {
				expect(error.errorCode).toBe("INVOICE_ALREADY_PAID");
			}
		}
	});

	it("throws INVOICE_ALREADY_FINALIZED for repeated finalization", () => {
		try {
			transitionInvoice(InvoiceStatus.OPEN, { type: "FINALIZE" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (error instanceof ApiError) {
				expect(error.errorCode).toBe("INVOICE_ALREADY_FINALIZED");
			}
		}
	});

	it("throws INVALID_STATUS for an unknown status", () => {
		try {
			// SAFETY: intentionally passing an invalid status value to verify the runtime INVALID_STATUS guard.
			transitionInvoice("bogus" as InvoiceStatus, { type: "PAY" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (error instanceof ApiError) {
				expect(error.errorCode).toBe("INVALID_STATUS");
			}
		}
	});
});

describe("canTransitionInvoice", () => {
	it("returns true for valid transitions", () => {
		expect(canTransitionInvoice(InvoiceStatus.OPEN, { type: "VOID" })).toBe(
			true,
		);
	});

	it("returns false for invalid transitions", () => {
		expect(canTransitionInvoice(InvoiceStatus.PAID, { type: "VOID" })).toBe(
			false,
		);
	});
});
