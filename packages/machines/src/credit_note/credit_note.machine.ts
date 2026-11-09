import { CreditNoteStatus } from "@senly/shared";
import { setup } from "xstate";

export const creditNoteMachine = setup({
	types: {} as { events: CreditNoteEvent },
}).createMachine({
	id: "credit_note",
	initial: CreditNoteStatus.ISSUED,
	states: {
		[CreditNoteStatus.ISSUED]: {
			on: {
				VOID: CreditNoteStatus.VOID,
			},
		},
		[CreditNoteStatus.VOID]: {
			type: "final",
		},
	},
});

export type CreditNoteEvent = { type: "VOID" };
