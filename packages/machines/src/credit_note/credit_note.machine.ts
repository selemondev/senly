import { CreditNoteStatus } from "@senly/shared";
import { setup } from "xstate";

interface CreditNoteMachineTypes {
	events?: CreditNoteEvent;
}

const creditNoteMachineTypes: CreditNoteMachineTypes = {};

export const creditNoteMachine = setup({
	types: creditNoteMachineTypes,
}).createMachine({
	id: "credit_note",
	initial: CreditNoteStatus.ISSUED,
	states: {
		[CreditNoteStatus.ISSUED]: {
			on: {
				VOID: {
					target: CreditNoteStatus.VOID,
					description:
						"the credit note is voided, taking its credit back from the invoice or customer balance",
				},
			},
		},
		[CreditNoteStatus.VOID]: {
			type: "final",
		},
	},
});

export type CreditNoteEvent = { type: "VOID" };
