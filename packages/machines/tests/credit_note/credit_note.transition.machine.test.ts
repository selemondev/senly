import { ApiError } from "@senly/errors";
import { CreditNoteStatus } from "@senly/shared";
import { describe, expect, it } from "vitest";

import {
	canTransitionCreditNote,
	creditNoteLifecycle,
	transitionCreditNote,
} from "../../src/credit_note/credit_note.transition.machine.js";

describe("creditNoteLifecycle", () => {
	it("voids an issued credit note", () => {
		expect(
			transitionCreditNote(CreditNoteStatus.ISSUED, { type: "VOID" }),
		).toBe(CreditNoteStatus.VOID);
	});

	it("refuses to void a void credit note", () => {
		expect(
			canTransitionCreditNote(CreditNoteStatus.VOID, { type: "VOID" }),
		).toBe(false);
		try {
			transitionCreditNote(CreditNoteStatus.VOID, { type: "VOID" });
			throw new Error("expected to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(ApiError);
			if (error instanceof ApiError) {
				expect(error.errorCode).toBe("INVALID_STATUS_TRANSITION");
				expect(error.statusCode).toBe(409);
			}
		}
	});

	it("voids only from ISSUED", () => {
		expect(creditNoteLifecycle.sources({ type: "VOID" })).toEqual([
			CreditNoteStatus.ISSUED,
		]);
	});
});
