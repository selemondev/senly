import type { InvoiceStatus } from "../../../../src/lanes/domain/contract";

export type InvoiceAction =
	| "edit"
	| "add_line"
	| "finalize"
	| "void"
	| "mark_uncollectible";

/** An action the page offers, with why it can't be pressed yet if it can't. */
export type InvoiceActionOffer = {
	action: InvoiceAction;
	disabledReason: string | null;
};

/** Read after "Finalize — " in the button's accessible name and title. */
export const FINALIZE_NEEDS_LINES = "add a line first";

/**
 * The actions `packages/machines/src/invoice/invoice.machine.ts` allows from
 * `status`, in the order the page shows them. Pay is left out: it charges
 * the customer. Finalize stays on an empty draft, disabled with its reason,
 * because the SDK refuses to finalize an invoice with no lines.
 */
export const invoiceActionsFor = (
	status: InvoiceStatus,
	lineCount: number,
): InvoiceActionOffer[] => {
	switch (status) {
		case "DRAFT":
			return [
				{ action: "edit", disabledReason: null },
				{ action: "add_line", disabledReason: null },
				{
					action: "finalize",
					disabledReason: lineCount === 0 ? FINALIZE_NEEDS_LINES : null,
				},
				{ action: "void", disabledReason: null },
			];
		case "OPEN":
			return [
				{ action: "void", disabledReason: null },
				{ action: "mark_uncollectible", disabledReason: null },
			];
		case "PAID":
		case "VOID":
		case "UNCOLLECTIBLE":
			return [];
	}
};
