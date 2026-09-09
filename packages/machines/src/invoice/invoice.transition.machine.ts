import { ApiError } from "@senly/errors";
import { InvoiceStatus } from "@senly/shared";
import { createActor } from "xstate";

import type { InvoiceEvent } from "./invoice.machine";
import { invoiceMachine } from "./invoice.machine";

const INVOICE_ERROR_MAP: Record<string, { message: string; code: string }> = {
	[`FINALIZE:${InvoiceStatus.OPEN}`]: {
		message: "Invoice is already finalized",
		code: "INVOICE_ALREADY_FINALIZED",
	},
	[`FINALIZE:${InvoiceStatus.PAID}`]: {
		message: "Invoice is already paid",
		code: "INVOICE_ALREADY_PAID",
	},
	[`PAY:${InvoiceStatus.DRAFT}`]: {
		message: "Invoice must be finalized before it can be paid",
		code: "INVOICE_NOT_FINALIZED",
	},
	[`PAY:${InvoiceStatus.PAID}`]: {
		message: "Invoice is already paid",
		code: "INVOICE_ALREADY_PAID",
	},
	[`VOID:${InvoiceStatus.PAID}`]: {
		message: "Cannot void a paid invoice",
		code: "INVOICE_ALREADY_PAID",
	},
	[`VOID:${InvoiceStatus.VOID}`]: {
		message: "Invoice is already voided",
		code: "INVOICE_ALREADY_VOIDED",
	},
	[`MARK_UNCOLLECTIBLE:${InvoiceStatus.DRAFT}`]: {
		message: "Invoice must be finalized before it can be marked uncollectible",
		code: "INVOICE_NOT_FINALIZED",
	},
	[`MARK_UNCOLLECTIBLE:${InvoiceStatus.PAID}`]: {
		message: "Cannot mark a paid invoice as uncollectible",
		code: "INVOICE_ALREADY_PAID",
	},
	[`MARK_UNCOLLECTIBLE:${InvoiceStatus.UNCOLLECTIBLE}`]: {
		message: "Invoice is already marked uncollectible",
		code: "INVOICE_ALREADY_UNCOLLECTIBLE",
	},
	[`MARK_UNCOLLECTIBLE:${InvoiceStatus.VOID}`]: {
		message: "Cannot mark a voided invoice as uncollectible",
		code: "INVOICE_ALREADY_VOIDED",
	},
	[`VOID:${InvoiceStatus.UNCOLLECTIBLE}`]: {
		message: "Cannot void an uncollectible invoice",
		code: "INVOICE_ALREADY_UNCOLLECTIBLE",
	},
	[`PAY:${InvoiceStatus.VOID}`]: {
		message: "Cannot pay a voided invoice",
		code: "INVOICE_ALREADY_VOIDED",
	},
	[`PAY:${InvoiceStatus.UNCOLLECTIBLE}`]: {
		message: "Cannot pay an uncollectible invoice",
		code: "INVOICE_ALREADY_UNCOLLECTIBLE",
	},
	[`FINALIZE:${InvoiceStatus.VOID}`]: {
		message: "Cannot finalize a voided invoice",
		code: "INVOICE_ALREADY_VOIDED",
	},
	[`FINALIZE:${InvoiceStatus.UNCOLLECTIBLE}`]: {
		message: "Cannot finalize an uncollectible invoice",
		code: "INVOICE_ALREADY_UNCOLLECTIBLE",
	},
};

const resolveInvoiceState = (currentStatus: InvoiceStatus) => {
	if (!(currentStatus in invoiceMachine.states)) {
		throw new ApiError(
			`Invalid invoice status '${currentStatus}'`,
			"INVALID_STATUS",
			400,
		);
	}

	return invoiceMachine.resolveState({ value: currentStatus });
};

export const transitionInvoice = (
	currentStatus: InvoiceStatus,
	event: InvoiceEvent,
): InvoiceStatus => {
	const snapshot = resolveInvoiceState(currentStatus);

	if (!snapshot.can(event)) {
		const key = `${event.type}:${currentStatus}`;
		const specific = INVOICE_ERROR_MAP[key];

		if (specific) {
			throw new ApiError(specific.message, specific.code, 400);
		}

		throw new ApiError(
			`Cannot '${event.type}' an invoice in '${currentStatus}' status`,
			"INVALID_STATUS_TRANSITION",
			400,
		);
	}

	const actor = createActor(invoiceMachine, { snapshot });
	actor.start();
	actor.send(event);
	const after = actor.getSnapshot().value;
	actor.stop();

	return after as InvoiceStatus;
};

export const canTransitionInvoice = (
	currentStatus: InvoiceStatus,
	event: InvoiceEvent,
): boolean => resolveInvoiceState(currentStatus).can(event);
