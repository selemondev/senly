import { InvoiceStatus } from "@senly/shared";

import { defineLifecycle } from "../lifecycle";
import type { InvoiceEvent } from "./invoice.machine";
import { invoiceMachine } from "./invoice.machine";

export const invoiceLifecycle = defineLifecycle<InvoiceStatus, InvoiceEvent>({
	machine: invoiceMachine,
	name: "invoice",
	subject: "an invoice",
	errors: {
		[`FINALIZE:${InvoiceStatus.OPEN}`]: {
			message: "Invoice is already finalized",
			code: "INVOICE_ALREADY_FINALIZED",
			status: 400,
		},
		[`FINALIZE:${InvoiceStatus.PAID}`]: {
			message: "Invoice is already paid",
			code: "INVOICE_ALREADY_PAID",
			status: 400,
		},
		[`PAY:${InvoiceStatus.DRAFT}`]: {
			message: "Invoice must be finalized before it can be paid",
			code: "INVOICE_NOT_FINALIZED",
			status: 400,
		},
		[`PAY:${InvoiceStatus.PAID}`]: {
			message: "Invoice is already paid",
			code: "INVOICE_ALREADY_PAID",
			status: 400,
		},
		[`VOID:${InvoiceStatus.PAID}`]: {
			message: "Cannot void a paid invoice",
			code: "INVOICE_ALREADY_PAID",
			status: 400,
		},
		[`VOID:${InvoiceStatus.VOID}`]: {
			message: "Invoice is already voided",
			code: "INVOICE_ALREADY_VOIDED",
			status: 400,
		},
		[`MARK_UNCOLLECTIBLE:${InvoiceStatus.DRAFT}`]: {
			message:
				"Invoice must be finalized before it can be marked uncollectible",
			code: "INVOICE_NOT_FINALIZED",
			status: 400,
		},
		[`MARK_UNCOLLECTIBLE:${InvoiceStatus.PAID}`]: {
			message: "Cannot mark a paid invoice as uncollectible",
			code: "INVOICE_ALREADY_PAID",
			status: 400,
		},
		[`MARK_UNCOLLECTIBLE:${InvoiceStatus.UNCOLLECTIBLE}`]: {
			message: "Invoice is already marked uncollectible",
			code: "INVOICE_ALREADY_UNCOLLECTIBLE",
			status: 400,
		},
		[`MARK_UNCOLLECTIBLE:${InvoiceStatus.VOID}`]: {
			message: "Cannot mark a voided invoice as uncollectible",
			code: "INVOICE_ALREADY_VOIDED",
			status: 400,
		},
		[`PAY:${InvoiceStatus.VOID}`]: {
			message: "Cannot pay a voided invoice",
			code: "INVOICE_ALREADY_VOIDED",
			status: 400,
		},
		[`FINALIZE:${InvoiceStatus.VOID}`]: {
			message: "Cannot finalize a voided invoice",
			code: "INVOICE_ALREADY_VOIDED",
			status: 400,
		},
		[`FINALIZE:${InvoiceStatus.UNCOLLECTIBLE}`]: {
			message: "Cannot finalize an uncollectible invoice",
			code: "INVOICE_ALREADY_UNCOLLECTIBLE",
			status: 400,
		},
	},
});

export const transitionInvoice = invoiceLifecycle.transition;

export const canTransitionInvoice = invoiceLifecycle.can;
