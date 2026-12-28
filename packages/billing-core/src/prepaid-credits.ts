import {
	currencyExponent,
	formatMoney as formatSharedMoney,
	KENYAN_PHONE_MESSAGE,
	money as sharedMoney,
	parseCurrency,
} from "@senly/shared";

import { checkoutCurrencyFormat, checkoutMajorAmount } from "./checkout";
import type { AnimatedNumberFormat } from "./format";
import { fill, plural } from "./template";
import { WARNING_RATIO } from "./usage";
import { maskPhone } from "./validation";

export type PrepaidCreditsStatus =
	| "idle"
	| "processing"
	| "succeeded"
	| "failed";

export type PrepaidCreditsTopUpStatus = "succeeded" | "pending" | "failed";

/** A past top-up; `network` is a network id from `networks`, or a label shown as is. */
export type PrepaidCreditsTopUp<Node = string> = {
	id: string;
	date: Node;
	amount: number;
	network: string;
	status: PrepaidCreditsTopUpStatus;
};

export type PrepaidCreditsTopUpRequest = {
	amount: number;
	network: string;
	phoneNumber: string;
};

export type PrepaidCreditsLabels<Node = string> = {
	title: Node;
	balance: Node;
	/** Text after the meter; `{baseline}` is the formatted baseline, e.g. "of KES 2,600 average monthly spend". */
	baseline: string;
	daysLeftNone: string;
	/** `{count}` is the number of whole days the balance covers. */
	daysLeftOne: string;
	/** `{count}` is the number of whole days the balance covers. */
	daysLeftOther: string;
	lowBalance: Node;
	noBalance: Node;
	topUpTitle: Node;
	amount: Node;
	customAmount: Node;
	customAmountPlaceholder: string;
	network: Node;
	phone: Node;
	phonePlaceholder: string;
	hint: Node;
	submit: Node;
	processing: Node;
	succeeded: string;
	/** Shown while the customer approves the prompt; `{amount}` is formatted and `{phone}` masked. */
	approve: string;
	/** `approve` while the phone field is empty; `{amount}` is replaced. */
	approveNoPhone: string;
	successTitle: Node;
	amountAdded: Node;
	newBalance: Node;
	paidWith: Node;
	reference: Node;
	done: Node;
	failed: Node;
	retry: Node;
	amountRequired: string;
	amountInvalid: string;
	/** `{min}` is the formatted minimum. */
	amountMin: string;
	/** `{max}` is the formatted maximum. */
	amountMax: string;
	phoneRequired: string;
	phoneInvalid: string;
	phoneKenyan: string;
	history: Node;
	historyEmpty: Node;
	historyDate: Node;
	historyNetwork: Node;
	historyAmount: Node;
	historyStatus: Node;
	topUpStatus: Record<PrepaidCreditsTopUpStatus, string>;
};

export type PrepaidCreditsBalanceTone = "default" | "warning" | "critical";

export const DEFAULT_PREPAID_CREDITS_PRESETS = [500, 1000, 2500, 5000];

export const PREPAID_AMOUNT_PATTERN = /^\d+(\.\d{1,2})?$/;

/** The button keeps its success check on screen this long before the receipt replaces the form. */
export const PREPAID_RECEIPT_DELAY_MS = 1400;

/** The amount choice that reads the custom field instead of a preset. */
export const PREPAID_CUSTOM_AMOUNT = "custom";

export const defaultPrepaidCreditsLabels: PrepaidCreditsLabels = {
	title: "Prepaid credits",
	balance: "Credit balance",
	baseline: "of {baseline} average monthly spend",
	daysLeftNone: "Less than a day left at current usage",
	daysLeftOne: "About {count} day left at current usage",
	daysLeftOther: "About {count} days left at current usage",
	lowBalance: "Balance is running low. Top up to keep services running.",
	noBalance: "No credits left. Top up to resume usage.",
	topUpTitle: "Top up",
	amount: "Amount",
	customAmount: "Other amount",
	customAmountPlaceholder: "Enter amount",
	network: "Network",
	phone: "Phone number",
	phonePlaceholder: "07XX XXX XXX",
	hint: "A payment prompt is sent to this phone number.",
	submit: "Top up",
	processing: "Processing",
	succeeded: "Topped up",
	approve: "Approve the {amount} top-up on your phone ({phone})",
	approveNoPhone: "Approve the {amount} top-up on your phone",
	successTitle: "Top-up complete",
	amountAdded: "Amount added",
	newBalance: "New balance",
	paidWith: "Paid with",
	reference: "Reference",
	done: "Done",
	failed: "The top-up did not go through.",
	retry: "Try again",
	amountRequired: "Choose or enter an amount.",
	amountInvalid: "Enter the amount in digits.",
	amountMin: "Enter at least {min}.",
	amountMax: "Enter {max} or less.",
	phoneRequired: "Enter your phone number.",
	phoneInvalid: "Use digits, spaces and + only.",
	phoneKenyan: KENYAN_PHONE_MESSAGE,
	history: "Recent top-ups",
	historyEmpty: "No top-ups yet.",
	historyDate: "Date",
	historyNetwork: "Network",
	historyAmount: "Amount",
	historyStatus: "Status",
	topUpStatus: { succeeded: "Completed", pending: "Pending", failed: "Failed" },
};

/** Accepts spaces and thousands commas; returns minor units when `currency` is given. */
export function parsePrepaidAmount(
	value: string,
	currency?: string,
): number | null {
	const compact = value.replace(/[\s,]/g, "");
	if (currency === undefined) {
		const amount = Number(compact);
		return PREPAID_AMOUNT_PATTERN.test(compact) && Number.isFinite(amount)
			? amount
			: null;
	}
	if (!/^\d+(?:\.\d+)?$/.test(compact)) return null;
	const [whole, fraction = ""] = compact.split(".");
	const exponent = currencyExponent(currency);
	if (fraction.length > exponent) return null;
	const amount = Number(whole + fraction.padEnd(exponent, "0"));
	return Number.isSafeInteger(amount) ? amount : null;
}

/** A preset `defaultAmount` selects that preset; without one the second preset starts selected. */
export function initialPrepaidAmountChoice(
	presets: readonly number[],
	defaultAmount: number | undefined,
): string {
	if (defaultAmount === undefined)
		return presets.length > 1
			? String(presets[1])
			: presets.length === 1
				? String(presets[0])
				: PREPAID_CUSTOM_AMOUNT;
	return presets.includes(defaultAmount)
		? String(defaultAmount)
		: PREPAID_CUSTOM_AMOUNT;
}

export function initialPrepaidCustomAmount(
	presets: readonly number[],
	defaultAmount: number | undefined,
	currency?: string,
): string {
	if (defaultAmount === undefined || presets.includes(defaultAmount)) return "";
	return String(
		currency ? checkoutMajorAmount(defaultAmount, currency) : defaultAmount,
	);
}

export function prepaidSelectedAmount(
	choice: string,
	customValue: string,
	currency?: string,
): number | null {
	return choice === PREPAID_CUSTOM_AMOUNT
		? parsePrepaidAmount(customValue, currency)
		: Number(choice);
}

export type PrepaidAmountInput = {
	choice: string;
	customValue: string;
	minAmount?: number;
	maxAmount?: number;
};

export type PrepaidAmountLabels = Pick<
	PrepaidCreditsLabels,
	"amountRequired" | "amountInvalid" | "amountMin" | "amountMax"
>;

/** Returns the message to show, or null when the amount can be submitted. */
export function validatePrepaidAmount(
	value: number | null,
	input: PrepaidAmountInput,
	labels: PrepaidAmountLabels,
	formatMoney: (value: number) => string,
): string | null {
	const { choice, customValue, minAmount, maxAmount } = input;
	if (choice === PREPAID_CUSTOM_AMOUNT && !customValue.trim())
		return labels.amountRequired;
	if (value === null) return labels.amountInvalid;
	if (value <= 0) return labels.amountRequired;
	if (minAmount !== undefined && value < minAmount)
		return fill(labels.amountMin, { min: formatMoney(minAmount) });
	if (maxAmount !== undefined && value > maxAmount)
		return fill(labels.amountMax, { max: formatMoney(maxAmount) });
	return null;
}

/** Balance below which the meter turns amber; defaults to 20% of the baseline. */
export function prepaidLowBalanceThreshold(
	lowBalanceThreshold: number | undefined,
	baseline: number | undefined,
): number | undefined {
	return (
		lowBalanceThreshold ??
		(baseline !== undefined && baseline > 0
			? baseline * (1 - WARNING_RATIO)
			: undefined)
	);
}

export function prepaidBalanceTone(
	balance: number,
	threshold: number | undefined,
): PrepaidCreditsBalanceTone {
	if (balance <= 0) return "critical";
	if (threshold !== undefined && balance <= threshold) return "warning";
	return "default";
}

/** Whole days the balance covers; null at zero. */
export function prepaidDaysLeft(
	balance: number,
	dailyUsage: number | undefined,
): number | null {
	return dailyUsage !== undefined && dailyUsage > 0 && balance > 0
		? Math.floor(balance / dailyUsage)
		: null;
}

export type PrepaidDaysLeftLabels = Pick<
	PrepaidCreditsLabels,
	"daysLeftNone" | "daysLeftOne" | "daysLeftOther"
>;

export function prepaidDaysLeftText(
	days: number | null,
	labels: PrepaidDaysLeftLabels,
	locales?: string,
): string | null {
	if (days === null) return null;
	if (days === 0) return labels.daysLeftNone;
	return fill(
		plural(
			new Intl.PluralRules(locales),
			days,
			labels.daysLeftOne,
			labels.daysLeftOther,
		),
		{ count: new Intl.NumberFormat(locales).format(days) },
	);
}

export type PrepaidApproveLabels = Pick<
	PrepaidCreditsLabels,
	"approve" | "approveNoPhone"
>;

export function prepaidApproveText(
	labels: PrepaidApproveLabels,
	amount: string,
	phone: string,
): string {
	return phone.trim()
		? fill(labels.approve, { amount, phone: maskPhone(phone) })
		: fill(labels.approveNoPhone, { amount });
}

export type PrepaidMoneyFormat = {
	formatMoney: (value: number) => string;
	/** Converts an amount to the value shown by `AnimatedNumber` (major units when `currency` is set). */
	displayAmount: (value: number) => number;
	/** `AnimatedNumber` format options derived from `currency` when `format` is omitted. */
	numberFormat: AnimatedNumberFormat | undefined;
	/** The currency symbol the format prints, for the custom amount field's prefix. */
	currency: string | undefined;
};

export function createPrepaidMoneyFormat(
	locales: string | undefined,
	format: AnimatedNumberFormat | undefined,
	currency?: string,
): PrepaidMoneyFormat {
	if (currency) {
		const code = parseCurrency(currency);
		return {
			formatMoney: (value) =>
				formatSharedMoney(sharedMoney(Math.round(value), code), locales),
			displayAmount: (value) => checkoutMajorAmount(value, code),
			numberFormat: format ?? checkoutCurrencyFormat(code),
			currency: code,
		};
	}
	const formatter = new Intl.NumberFormat(locales, format);
	return {
		formatMoney: (value) => formatter.format(value),
		displayAmount: (value) => value,
		numberFormat: format,
		currency: formatter
			.formatToParts(0)
			.find((part) => part.type === "currency")?.value,
	};
}
