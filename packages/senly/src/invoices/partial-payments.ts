import { ApiError, type ErrorContextValue } from "@senly/errors";
import {
	type Currency,
	formatMoney,
	money,
	parseCurrency,
} from "@senly/shared";
import * as z from "zod";

import { moneyOptionForCurrency } from "@/core/init/money-options";
import {
	defaultAmountStep,
	isOnAmountStep,
	quantizeToAmountStep,
	refuseAmountOffStep,
} from "@/core/payments/money-scale";
import type { AmountRules } from "@/core/payments/payment-method-router";
import { PUBLISHED_CURRENCY } from "@/core/schemas/versions/2026-12-27/api/published-currency";
import type { SenlyOptions } from "@/core/types/init";
import { jsonValueSchema } from "@/core/utils/metadata";

export const PARTIAL_PAYMENTS_SETTINGS = ["allowed", "disallowed"] as const;

export type PartialPaymentsSetting = (typeof PARTIAL_PAYMENTS_SETTINGS)[number];

export type InvoicePaymentAmountRefusal =
	| "not_positive_integer"
	| "exceeds_amount_due"
	| "invalid_payment_step"
	| "below_minimum"
	| "partial_payments_disallowed";

export type InvoicePaymentAmountCheck =
	| { ok: true; partial: boolean }
	| { ok: false; reason: InvoicePaymentAmountRefusal };

type PartialPaymentOptions = Pick<SenlyOptions, "invoices"> &
	Partial<Pick<SenlyOptions, "version">>;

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
		return { ok: false, reason: "invalid_payment_step" };
	}
	if (amount < minimumPartialPayment(options, currency, resolvedRules)) {
		return { ok: false, reason: "below_minimum" };
	}
	return { ok: true, partial: true };
};

const AMOUNT_REFUSAL_MESSAGE: Record<InvoicePaymentAmountRefusal, string> = {
	not_positive_integer: "is not a positive integer in minor units",
	exceeds_amount_due: "is more than the invoice's amount_due",
	invalid_payment_step: "is not a multiple of the currency's payment step",
	below_minimum: "is below the smallest partial payment",
	partial_payments_disallowed:
		"is less than amount_due, and this invoice takes only full payments",
};

const invoicePaymentAmountError = (
	options: PartialPaymentOptions,
	invoice: { id: string } & PartialPaymentInvoice,
	requested: ErrorContextValue,
	reason: InvoicePaymentAmountRefusal,
	rules?: AmountRules,
) =>
	new ApiError(
		`Amount ${JSON.stringify(requested)} for invoice '${invoice.id}' ${AMOUNT_REFUSAL_MESSAGE[reason]}.`,
		"INVOICE_PAYMENT_AMOUNT_INVALID",
		reason === "not_positive_integer" ? 400 : 422,
		{
			reason:
				options.version === "2026-11-26" && reason === "invalid_payment_step"
					? "not_whole_shillings"
					: reason,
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
	const parsedAmount = z.number().safeParse(requested);
	if (
		!parsedAmount.success ||
		!Number.isSafeInteger(parsedAmount.data) ||
		parsedAmount.data <= 0
	) {
		const parsedContextValue = jsonValueSchema.safeParse(requested);
		const contextAmount: ErrorContextValue = parsedAmount.success
			? parsedAmount.data
			: parsedContextValue.success
				? parsedContextValue.data
				: String(requested);
		throw invoicePaymentAmountError(
			options,
			invoice,
			contextAmount,
			"not_positive_integer",
			resolvedRules,
		);
	}
	const amount = parsedAmount.data;
	if (amount === invoice.amount_due) {
		refuseAmountOffStep(
			invoice.amount_due,
			currency,
			resolvedRules,
			`The amount due on invoice '${invoice.id}'`,
		);
		return invoice.amount_due;
	}
	if (amount > invoice.amount_due) {
		throw invoicePaymentAmountError(
			options,
			invoice,
			amount,
			"exceeds_amount_due",
			resolvedRules,
		);
	}
	const check = checkInvoicePaymentAmount(
		options,
		invoice,
		amount,
		resolvedRules,
	);
	if (check.ok) {
		const remainder = invoice.amount_due - amount;
		if (!isOnAmountStep(remainder, resolvedRules.step)) {
			throw new ApiError(
				`Paying ${amount} on invoice '${invoice.id}' leaves ${remainder} minor units (${formatMoney(money(remainder, parseCurrency(currency)))}) due, which is not a multiple of ${resolvedRules.step}; pay the whole amount due or an amount that leaves a multiple of ${resolvedRules.step}`,
				"INVALID_AMOUNT",
				400,
				{
					param: "amount",
					amount,
					amount_due: invoice.amount_due,
					remainder,
				},
			);
		}
		return amount;
	}
	throw invoicePaymentAmountError(
		options,
		invoice,
		amount,
		check.reason,
		resolvedRules,
	);
};
