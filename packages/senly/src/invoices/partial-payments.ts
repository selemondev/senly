import { ApiError } from "@senly/errors";
import type { Currency } from "@senly/shared";

import { moneyOptionForCurrency } from "@/core/init/money-options";
import {
	isWholeShillingAmount,
	KES_MINOR_UNITS_PER_SHILLING,
	minorUnitsToShillingText,
	quantizeToShillingMinorUnits,
	refuseAmountNotWholeShillings,
} from "@/core/payments/money-scale";
import { PUBLISHED_CURRENCY } from "@/core/schemas/versions/2026-08-27/api/published-currency";
import type { SenlyOptions } from "@/core/types/init";

export const PARTIAL_PAYMENTS_SETTINGS = ["allowed", "disallowed"] as const;

export type PartialPaymentsSetting = (typeof PARTIAL_PAYMENTS_SETTINGS)[number];

export type InvoicePaymentAmountRefusal =
	| "not_positive_integer"
	| "exceeds_amount_due"
	| "not_whole_shillings"
	| "below_minimum"
	| "partial_payments_disallowed";

export type InvoicePaymentAmountCheck =
	| { ok: true; partial: boolean }
	| { ok: false; reason: InvoicePaymentAmountRefusal };

type PartialPaymentOptions = Pick<SenlyOptions, "invoices">;

export const partialPaymentsAllowed = (
	options: PartialPaymentOptions,
	invoice: { partial_payments: string | null },
): boolean =>
	(invoice.partial_payments ??
		options.invoices?.partialPayments ??
		"allowed") === "allowed";

export const minimumPartialPayment = (
	options: PartialPaymentOptions,
	currency: Currency = PUBLISHED_CURRENCY,
): number => {
	const configured = moneyOptionForCurrency(
		options.invoices?.minimumPartialPayment,
		currency,
	);
	const floor =
		currency === PUBLISHED_CURRENCY ? KES_MINOR_UNITS_PER_SHILLING : 1;
	return Math.max(configured ?? floor, floor);
};

export const minimumInvoicePayment = (
	options: PartialPaymentOptions,
	invoice: {
		amount_due: number;
		partial_payments: string | null;
		currency?: Currency;
	},
): number =>
	partialPaymentsAllowed(options, invoice)
		? Math.min(
				minimumPartialPayment(options, invoice.currency ?? PUBLISHED_CURRENCY),
				invoice.amount_due,
			)
		: invoice.amount_due;

export const checkInvoicePaymentAmount = (
	options: PartialPaymentOptions,
	invoice: {
		amount_due: number;
		partial_payments: string | null;
		currency?: Currency;
	},
	amount: number,
): InvoicePaymentAmountCheck => {
	const currency = invoice.currency ?? PUBLISHED_CURRENCY;
	const fullAmount = quantizeToShillingMinorUnits(invoice.amount_due);
	if (amount === invoice.amount_due || amount === fullAmount) {
		return { ok: true, partial: false };
	}
	if (amount > fullAmount) {
		return { ok: false, reason: "exceeds_amount_due" };
	}
	if (!partialPaymentsAllowed(options, invoice)) {
		return { ok: false, reason: "partial_payments_disallowed" };
	}
	if (!isWholeShillingAmount(amount)) {
		return { ok: false, reason: "not_whole_shillings" };
	}
	if (amount < minimumPartialPayment(options, currency)) {
		return { ok: false, reason: "below_minimum" };
	}
	return { ok: true, partial: true };
};

const AMOUNT_REFUSAL_MESSAGE: Record<InvoicePaymentAmountRefusal, string> = {
	not_positive_integer: "is not a positive integer in minor units",
	exceeds_amount_due: "is more than the invoice's amount_due",
	not_whole_shillings: "is not a whole number of shillings",
	below_minimum: "is below the smallest partial payment",
	partial_payments_disallowed:
		"is less than amount_due, and this invoice takes only full payments",
};

const invoicePaymentAmountError = (
	options: PartialPaymentOptions,
	invoice: {
		id: string;
		amount_due: number;
		partial_payments: string | null;
		currency?: Currency;
	},
	requested: unknown,
	reason: InvoicePaymentAmountRefusal,
) =>
	new ApiError(
		`Amount ${JSON.stringify(requested)} for invoice '${invoice.id}' ${AMOUNT_REFUSAL_MESSAGE[reason]}.`,
		"INVOICE_PAYMENT_AMOUNT_INVALID",
		reason === "not_positive_integer" ? 400 : 422,
		{
			reason,
			amount: requested,
			amount_due: invoice.amount_due,
			minimum: minimumInvoicePayment(options, invoice),
			partial_payments: partialPaymentsAllowed(options, invoice)
				? "allowed"
				: "disallowed",
		},
	);

export const requireInvoicePaymentAmount = (
	options: PartialPaymentOptions,
	invoice: {
		id: string;
		amount_due: number;
		partial_payments: string | null;
		currency?: Currency;
	},
	requested: unknown,
): number => {
	if (requested === undefined || requested === null) {
		refuseAmountNotWholeShillings(
			invoice.amount_due,
			`The amount due on invoice '${invoice.id}'`,
		);
		return invoice.amount_due;
	}
	if (
		typeof requested !== "number" ||
		!Number.isSafeInteger(requested) ||
		requested <= 0
	) {
		throw invoicePaymentAmountError(
			options,
			invoice,
			requested,
			"not_positive_integer",
		);
	}
	if (requested === invoice.amount_due) {
		refuseAmountNotWholeShillings(
			invoice.amount_due,
			`The amount due on invoice '${invoice.id}'`,
		);
		return invoice.amount_due;
	}
	if (requested > invoice.amount_due) {
		throw invoicePaymentAmountError(
			options,
			invoice,
			requested,
			"exceeds_amount_due",
		);
	}
	const check = checkInvoicePaymentAmount(options, invoice, requested);
	if (check.ok) {
		const remainder = invoice.amount_due - requested;
		if (!isWholeShillingAmount(remainder)) {
			throw new ApiError(
				`Paying ${requested} on invoice '${invoice.id}' leaves ${remainder} minor units (KES ${minorUnitsToShillingText(remainder)}) due, but M-PESA charges whole shillings; pay the whole amount due or an amount that leaves a multiple of ${KES_MINOR_UNITS_PER_SHILLING}`,
				"INVALID_AMOUNT",
				400,
				{
					param: "amount",
					amount: requested,
					amount_due: invoice.amount_due,
					remainder,
				},
			);
		}
		return requested;
	}
	throw invoicePaymentAmountError(options, invoice, requested, check.reason);
};
