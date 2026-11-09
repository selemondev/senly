import { InvoiceStatus } from "@senly/shared";
import { setup } from "xstate";

export const invoiceMachine = setup({
	types: {} as { events: InvoiceEvent },
}).createMachine({
	id: "invoice",
	initial: InvoiceStatus.DRAFT,
	states: {
		[InvoiceStatus.DRAFT]: {
			on: {
				FINALIZE: InvoiceStatus.OPEN,
				VOID: InvoiceStatus.VOID,
			},
		},
		[InvoiceStatus.OPEN]: {
			on: {
				PAY: InvoiceStatus.PAID,
				VOID: InvoiceStatus.VOID,
				MARK_UNCOLLECTIBLE: InvoiceStatus.UNCOLLECTIBLE,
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
				PAY: InvoiceStatus.PAID,
				VOID: InvoiceStatus.VOID,
			},
		},
	},
});

export type InvoiceEvent =
	| { type: "FINALIZE" }
	| { type: "PAY" }
	| { type: "VOID" }
	| { type: "MARK_UNCOLLECTIBLE" };
