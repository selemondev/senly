import type { CreditNoteStatus } from "@senly/shared";

import { defineLifecycle } from "../lifecycle";
import type { CreditNoteEvent } from "./credit_note.machine";
import { creditNoteMachine } from "./credit_note.machine";

export const creditNoteLifecycle = defineLifecycle<
	CreditNoteStatus,
	CreditNoteEvent
>({
	machine: creditNoteMachine,
	name: "credit note",
	subject: "a credit note",
});

export const transitionCreditNote = creditNoteLifecycle.transition;

export const canTransitionCreditNote = creditNoteLifecycle.can;
