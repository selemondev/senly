import { InvoiceStatus } from "@senly/shared";
import { setup } from "xstate";

const PAID =
	"payments, credit notes or the customer balance bring the amount due to zero";
const VOIDED = "the invoice is voided";

export const invoiceMachine = setup({
	types: {} as { events: InvoiceEvent },
}).createMachine({
	id: "invoice",
	initial: InvoiceStatus.DRAFT,
	states: {
		[InvoiceStatus.DRAFT]: {
			on: {
				FINALIZE: {
					target: InvoiceStatus.OPEN,
					description: "the invoice is finalized and takes its number",
				},
				VOID: { target: InvoiceStatus.VOID, description: VOIDED },
			},
		},
		[InvoiceStatus.OPEN]: {
			on: {
				PAY: { target: InvoiceStatus.PAID, description: PAID },
				VOID: { target: InvoiceStatus.VOID, description: VOIDED },
				MARK_UNCOLLECTIBLE: {
					target: InvoiceStatus.UNCOLLECTIBLE,
					description: "the invoice is marked uncollectible",
				},
			},
		},
		[InvoiceStatus.PAID]: {
			type: "final",
		},
		[InvoiceStatus.VOID]: {
			type: "final",
		},
		[InvoiceStatus.UNCOLLECTIBLE]: {
			on: {
				PAY: { target: InvoiceStatus.PAID, description: PAID },
				VOID: { target: InvoiceStatus.VOID, description: VOIDED },
			},
		},
	},
});

export type InvoiceEvent =
	| { type: "FINALIZE" }
	| { type: "PAY" }
	| { type: "VOID" }
	| { type: "MARK_UNCOLLECTIBLE" };
