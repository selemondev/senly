import { InvoiceStatus } from "@senly/shared";
import { setup } from "xstate";

const VOIDED =
	"the invoice is voided, its subscription is paused with invoices voided or ends incomplete, or its test clock is deleted";

interface InvoiceMachineTypes {
	events?: InvoiceEvent;
}

const invoiceMachineTypes: InvoiceMachineTypes = {};

export const invoiceMachine = setup({
	types: invoiceMachineTypes,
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
				PAY: {
					target: InvoiceStatus.PAID,
					description:
						"payments, credit notes or the customer balance clear its amount due, or it finalizes with nothing due",
				},
				VOID: { target: InvoiceStatus.VOID, description: VOIDED },
				MARK_UNCOLLECTIBLE: {
					target: InvoiceStatus.UNCOLLECTIBLE,
					description:
						"the invoice is marked uncollectible, dunning ends with it unpaid, or its subscription is paused with invoices marked uncollectible",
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
				PAY: {
					target: InvoiceStatus.PAID,
					description: "payments or the customer balance clear its amount due",
				},
				VOID: {
					target: InvoiceStatus.VOID,
					description: "the invoice is voided through the API",
				},
			},
		},
	},
});

export type InvoiceEvent =
	| { type: "FINALIZE" }
	| { type: "PAY" }
	| { type: "VOID" }
	| { type: "MARK_UNCOLLECTIBLE" };
