import { ApiError } from "@senly/errors";

import { INVOICE_ROUNDING_DESCRIPTION } from "@/core/db/adapters/internal/adapter-constants";
import { refundTaxPortion } from "@/core/ledger";
import type { CreditNoteLineResponse } from "@/core/schemas";

export class CreditNoteAmountError extends ApiError {
	constructor(message: string, errorCode: string) {
		super(message, errorCode, 409);
	}
}

export interface CreditableLine {
	id: string;
	description: string;
	amount: number;
	tax_amount: number;
	discount_amount: number;
}

export interface CreditedAmounts {
	amount: number;
	tax: number;
	lines: CreditNoteLineResponse[];
}

export type CreditNoteAmountRequest =
	| { amount: number; lines?: undefined }
	| {
			amount?: undefined;
			lines: ReadonlyArray<{ invoice_item_id: string; amount: number }>;
	  };

const sum = (values: readonly number[]) =>
	values.reduce((total, value) => total + value, 0);

export const resolveCreditNoteAmounts = ({
	invoice,
	prior,
	request,
}: {
	invoice: { total: number; tax: number; lines: readonly CreditableLine[] };
	prior: readonly CreditedAmounts[];
	request: CreditNoteAmountRequest;
}): CreditedAmounts => {
	const priorAmount = sum(prior.map((note) => note.amount));
	const priorTax = sum(prior.map((note) => note.tax));
	const remaining = invoice.total - priorAmount;

	if (request.lines === undefined) {
		if (request.amount > remaining) {
			throw new CreditNoteAmountError(
				`Credit note amount ${request.amount} exceeds the ${remaining} left to credit on this invoice.`,
				"CREDIT_NOTE_AMOUNT_EXCEEDS_INVOICE",
			);
		}
		return {
			amount: request.amount,
			tax: refundTaxPortion({
				refundAmount: request.amount,
				capturedGross: invoice.total,
				capturedTax: invoice.tax,
				previouslyRefundedGross: priorAmount,
				previouslyRefundedTax: priorTax,
			}),
			lines: [],
		};
	}

	const priorLines = prior.flatMap((note) => note.lines);
	const seenLineIds = new Set<string>();
	const lines = request.lines.map((requested) => {
		if (seenLineIds.has(requested.invoice_item_id)) {
			throw new ApiError(
				`Invoice item ${requested.invoice_item_id} appears more than once in lines.`,
				"VALIDATION_ERROR",
				400,
				{ param: "lines", location: "body" },
			);
		}
		seenLineIds.add(requested.invoice_item_id);
		const line = invoice.lines.find(
			(candidate) => candidate.id === requested.invoice_item_id,
		);
		if (!line) {
			throw new CreditNoteAmountError(
				`Invoice item ${requested.invoice_item_id} is not on this invoice.`,
				"CREDIT_NOTE_LINE_NOT_FOUND",
			);
		}
		if (line.description === INVOICE_ROUNDING_DESCRIPTION) {
			throw new CreditNoteAmountError(
				`Invoice item ${line.id} is the invoice's rounding line and cannot be credited.`,
				"CREDIT_NOTE_AMOUNT_EXCEEDS_INVOICE",
			);
		}
		const credited = priorLines.filter(
			(entry) => entry.invoice_item_id === line.id,
		);
		const creditedAmount = sum(credited.map((entry) => entry.amount));
		const creditedTax = sum(credited.map((entry) => entry.tax));
		const lineGross = line.amount - line.discount_amount + line.tax_amount;
		const lineRemaining = lineGross - creditedAmount;
		if (requested.amount > lineRemaining) {
			throw new CreditNoteAmountError(
				`Credit of ${requested.amount} on invoice item ${line.id} exceeds the ${lineRemaining} left to credit on that item.`,
				"CREDIT_NOTE_AMOUNT_EXCEEDS_INVOICE",
			);
		}
		return {
			invoice_item_id: line.id,
			description: line.description,
			amount: requested.amount,
			tax: refundTaxPortion({
				refundAmount: requested.amount,
				capturedGross: lineGross,
				capturedTax: line.tax_amount,
				previouslyRefundedGross: creditedAmount,
				previouslyRefundedTax: creditedTax,
			}),
		};
	});

	const amount = sum(lines.map((line) => line.amount));
	if (amount > remaining) {
		throw new CreditNoteAmountError(
			`Credit note amount ${amount} exceeds the ${remaining} left to credit on this invoice.`,
			"CREDIT_NOTE_AMOUNT_EXCEEDS_INVOICE",
		);
	}
	return {
		amount,
		tax: Math.min(sum(lines.map((line) => line.tax)), invoice.tax - priorTax),
		lines,
	};
};
