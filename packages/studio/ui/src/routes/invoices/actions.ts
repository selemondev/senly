import type { InvoiceEvent } from "@senly/machines/invoice/invoice.machine";
import { canTransitionInvoice } from "@senly/machines/invoice/invoice.transition.machine";
import { InvoiceStatus as LifecycleStatus } from "@senly/shared";

import type {
	InvoiceFull,
	InvoiceStatus,
} from "../../../../src/lanes/domain/contract";

export type InvoiceAction =
	| "edit"
	| "add_line"
	| "finalize"
	| "void"
	| "mark_uncollectible";

export type InvoiceActionOffer = {
	action: InvoiceAction;
	disabledReason: string | null;
};

export const FINALIZE_NEEDS_LINES = "add a line first";

const can = (status: InvoiceStatus, type: InvoiceEvent["type"]): boolean =>
	canTransitionInvoice(LifecycleStatus[status], { type });

export const invoiceActionsFor = (
	status: InvoiceStatus,
	lineCount: number,
): InvoiceActionOffer[] => {
	const offers: InvoiceActionOffer[] = [];
	if (status === "DRAFT") {
		offers.push(
			{ action: "edit", disabledReason: null },
			{ action: "add_line", disabledReason: null },
		);
	}
	if (can(status, "FINALIZE")) {
		offers.push({
			action: "finalize",
			disabledReason: lineCount === 0 ? FINALIZE_NEEDS_LINES : null,
		});
	}
	if (can(status, "VOID")) {
		offers.push({ action: "void", disabledReason: null });
	}
	if (can(status, "MARK_UNCOLLECTIBLE")) {
		offers.push({ action: "mark_uncollectible", disabledReason: null });
	}
	return offers;
};

export const invoiceHasPdf = (
	invoice: Pick<InvoiceFull, "finalizedAt">,
): boolean => invoice.finalizedAt !== null;
