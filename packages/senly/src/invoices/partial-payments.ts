import { ApiError } from "@senly/errors";
import {
	type Currency,
	formatMoney,
	money,
	parseCurrency,
} from "@senly/shared";

import { moneyOptionForCurrency } from "@/core/init/money-options";
import {
	defaultAmountStep,
	isOnAmountStep,
	quantizeToAmountStep,
	refuseAmountOffStep,
} from "@/core/payments/money-scale";
import type { AmountRules } from "@/core/payments/payment-method-router";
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

type PartialPaymentInvoice = {
	amount_due: number;
	currency?: Currency;
	partial_payments: string | null;
};

const currencyOf = (
	invoice: Pick<PartialPaymentInvoice, "currency">,
): Currency => invoice.currency ?? PUBLISHED_CURRENCY;

const rulesFor = (
	invoice: Pick<PartialPaymentInvoice, "currency">,
	rules?: AmountRules,
): AmountRules => rules ?? { step: defaultAmountStep(currencyOf(invoice)) };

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
	rules?: AmountRules,
): number => {
	const configured = moneyOptionForCurrency(
		options.invoices?.minimumPartialPayment,
		currency,
	);
	const floor = rules?.step ?? defaultAmountStep(currency);
	return Math.max(configured ?? floor, floor);
};

export const minimumInvoicePayment = (
	options: PartialPaymentOptions,
	invoice: PartialPaymentInvoice,
	rules?: AmountRules,
): number => {
	const currency = currencyOf(invoice);
	const resolvedRules = rulesFor(invoice, rules);
	return partialPaymentsAllowed(options, invoice)
		? Math.min(
				minimumPartialPayment(options, currency, resolvedRules),
				invoice.amount_due,
			)
		: invoice.amount_due;
};

export const checkInvoicePaymentAmount = (
	options: PartialPaymentOptions,
	invoice: PartialPaymentInvoice,
	amount: number,
	rules?: AmountRules,
): InvoicePaymentAmountCheck => {
	const currency = currencyOf(invoice);
	const resolvedRules = rulesFor(invoice, rules);
	const fullAmount = quantizeToAmountStep(
		invoice.amount_due,
		resolvedRules.step,
	);
	if (amount === invoice.amount_due || amount === fullAmount) {
		return { ok: true, partial: false };
	}
	if (amount > fullAmount) {
		return { ok: false, reason: "exceeds_amount_due" };
	}
	if (!partialPaymentsAllowed(options, invoice)) {
		return { ok: false, reason: "partial_payments_disallowed" };
	}
	if (!isOnAmountStep(amount, resolvedRules.step)) {
		return { ok: false, reason: "not_whole_shillings" };
	}
	if (amount < minimumPartialPayment(options, currency, resolvedRules)) {
		return { ok: false, reason: "below_minimum" };
	}
	return { ok: true, partial: true };
};

const AMOUNT_REFUSAL_MESSAGE: Record<InvoicePaymentAmountRefusal, string> = {
	not_positive_integer: "is not a positive integer in minor units",
	exceeds_amount_due: "is more than the invoice's amount_due",
	not_whole_shillings: "is not a multiple of the currency's payment step",
	below_minimum: "is below the smallest partial payment",
	partial_payments_disallowed:
		"is less than amount_due, and this invoice takes only full payments",
};

const invoicePaymentAmountError = (
	options: PartialPaymentOptions,
	invoice: { id: string } & PartialPaymentInvoice,
	requested: unknown,
	reason: InvoicePaymentAmountRefusal,
	rules?: AmountRules,
) =>
	new ApiError(
		`Amount ${JSON.stringify(requested)} for invoice '${invoice.id}' ${AMOUNT_REFUSAL_MESSAGE[reason]}.`,
		"INVOICE_PAYMENT_AMOUNT_INVALID",
		reason === "not_positive_integer" ? 400 : 422,
		{
			reason,
			amount: requested,
			amount_due: invoice.amount_due,
			minimum: minimumInvoicePayment(options, invoice, rules),
			partial_payments: partialPaymentsAllowed(options, invoice)
				? "allowed"
				: "disallowed",
		},
	);

export const requireInvoicePaymentAmount = (
	options: PartialPaymentOptions,
	invoice: { id: string } & PartialPaymentInvoice,
	requested: unknown,
	rules?: AmountRules,
): number => {
	const currency = currencyOf(invoice);
	const resolvedRules = rulesFor(invoice, rules);
	if (requested === undefined || requested === null) {
		refuseAmountOffStep(
			invoice.amount_due,
			currency,
			resolvedRules,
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
			resolvedRules,
		);
	}
	if (requested === invoice.amount_due) {
		refuseAmountOffStep(
			invoice.amount_due,
			currency,
			resolvedRules,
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
			resolvedRules,
		);
	}
	const check = checkInvoicePaymentAmount(
		options,
		invoice,
		requested,
		resolvedRules,
	);
	if (check.ok) {
		const remainder = invoice.amount_due - requested;
		if (!isOnAmountStep(remainder, resolvedRules.step)) {
			throw new ApiError(
				`Paying ${requested} on invoice '${invoice.id}' leaves ${remainder} minor units (${formatMoney(money(remainder, parseCurrency(currency)))}) due, which is not a multiple of ${resolvedRules.step}; pay the whole amount due or an amount that leaves a multiple of ${resolvedRules.step}`,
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
	throw invoicePaymentAmountError(
		options,
		invoice,
		requested,
		check.reason,
		resolvedRules,
	);
};
