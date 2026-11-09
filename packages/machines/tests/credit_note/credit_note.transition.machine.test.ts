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
		expect(() =>
			transitionCreditNote(CreditNoteStatus.VOID, { type: "VOID" }),
		).toThrow(
			expect.objectContaining({
				errorCode: "INVALID_STATUS_TRANSITION",
				statusCode: 409,
			}) as Error,
		);
	});

	it("voids only from ISSUED", () => {
		expect(creditNoteLifecycle.sources({ type: "VOID" })).toEqual([
			CreditNoteStatus.ISSUED,
		]);
	});
});
