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
		case "UNCOLLECTIBLE":
			return [{ action: "void", disabledReason: null }];
		case "PAID":
		case "VOID":
			return [];
	}
};

export const invoiceHasPdf = (
	invoice: Pick<InvoiceFull, "finalizedAt">,
): boolean => invoice.finalizedAt !== null;
