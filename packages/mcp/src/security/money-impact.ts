import { z } from "zod";

import type { MonetaryResolution } from "./policy-gate";

export interface MoneyRecord {
	readonly currency?: string;
	readonly amount?: number;
	readonly amount_remaining?: number;
	readonly amount_due?: number;
}

export const MONEY_RECORD_SCHEMA = z.object({
	currency: z.string().optional(),
	amount: z.number().optional(),
	amount_remaining: z.number().optional(),
	amount_due: z.number().optional(),
});

/**
 * Reads one Senly record for the money resolver. Returns the parsed record
 * on a 2xx answer and `null` otherwise.
 */
export type MoneyRecordLookup = (path: string) => Promise<MoneyRecord | null>;

export interface MoneyRequest {
	readonly method: string;
	/** A path already accepted by `validateRelativePath`. */
	readonly path: string;
	readonly body?: unknown;
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

const MONEY_BODY_SCHEMA = z.object({
	amount: z.number().optional(),
	currency: z.string().optional(),
	payment_intent_id: z.string().optional(),
	invoice_id: z.string().optional(),
	lines: z.array(z.object({ amount: z.number().optional() })).optional(),
});

type ParsedMoneyBody = z.infer<typeof MONEY_BODY_SCHEMA>;

const unknownMoney = (reason: string): MonetaryResolution => ({
	kind: "unknown",
	reason,
});

const known = (amount: number, currency: string): MonetaryResolution => ({
	kind: "known",
	impacts: [{ amountMinorUnits: amount, currency: currency.toUpperCase() }],
});

const readAmount = (value: number | undefined): number | null =>
	value !== undefined && Number.isSafeInteger(value) ? value : null;

const readCurrency = (value: string | undefined): string | null =>
	value !== undefined && /^[A-Za-z]{3}$/.test(value.trim())
		? value.trim().toUpperCase()
		: null;

const fromRecord = (
	record: MoneyRecord | null,
	amountFields: readonly ("amount" | "amount_remaining" | "amount_due")[],
	label: string,
): MonetaryResolution => {
	if (record === null) {
		return unknownMoney(`the ${label} could not be read`);
	}
	const currency = readCurrency(record.currency);
	if (currency === null) {
		return unknownMoney(`the ${label} has no currency`);
	}
	for (const field of amountFields) {
		const amount = readAmount(record[field]);
		if (amount !== null && amount >= 0) {
			return known(amount, currency);
		}
	}
	return unknownMoney(`the ${label} has no amount`);
};

const lookupById = async (
	lookup: MoneyRecordLookup,
	collection: string,
	id: string | undefined,
): Promise<MoneyRecord | null> => {
	if (id === undefined || !ID_PATTERN.test(id)) {
		return null;
	}
	return lookup(`/${collection}/${encodeURIComponent(id)}`);
};

const sumLines = (lines: ParsedMoneyBody["lines"]): number | null => {
	if (lines === undefined || lines.length === 0) {
		return null;
	}
	let total = 0;
	for (const line of lines) {
		const amount = readAmount(line.amount);
		if (amount === null || amount < 0) {
			return null;
		}
		total += amount;
		if (!Number.isSafeInteger(total)) {
			return null;
		}
	}
	return total;
};

const bodyMoney = (
	body: ParsedMoneyBody,
	label: string,
): MonetaryResolution => {
	const amount = readAmount(body.amount);
	const currency = readCurrency(body.currency);
	if (amount === null || amount < 0) {
		return unknownMoney(`the ${label} amount is not a non-negative integer`);
	}
	if (currency === null) {
		return unknownMoney(`the ${label} has no ISO-4217 currency`);
	}
	return known(amount, currency);
};

/**
 * Works out the money a Senly API request moves from the request itself and
 * the records it names. It never trusts an amount the agent declares.
 * Every amount stays in its own currency; nothing is converted or summed
 * across currencies.
 */
export const resolveMonetaryImpact = async (
	request: MoneyRequest,
	lookup: MoneyRecordLookup,
): Promise<MonetaryResolution> => {
	const method = request.method.toUpperCase();
	if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
		return { kind: "none" };
	}

	const segments = request.path.split("/").filter((segment) => segment !== "");
	const parsedBody = MONEY_BODY_SCHEMA.safeParse(request.body);
	const body: ParsedMoneyBody = parsedBody.success ? parsedBody.data : {};
	const hasRawAmount =
		z.object({ amount: z.unknown() }).safeParse(request.body).success &&
		request.body !== null &&
		request.body !== undefined &&
		Object.hasOwn(request.body, "amount");
	const [collection, id, action] = segments;

	if (method === "POST") {
		if (collection === "payment_intents" && segments.length === 1) {
			return bodyMoney(body, "payment intent");
		}
		if (
			collection === "payment_intents" &&
			segments.length === 3 &&
			action === "confirm"
		) {
			return fromRecord(
				await lookupById(lookup, "payment_intents", id),
				["amount"],
				"payment intent",
			);
		}
		if (
			collection === "payment_intents" &&
			segments.length === 3 &&
			action === "external_reversals"
		) {
			const amount = readAmount(body.amount);
			if (amount === null || amount < 0) {
				return unknownMoney("the reversal has no amount");
			}
			const intent = await lookupById(lookup, "payment_intents", id);
			const currency = intent === null ? null : readCurrency(intent.currency);
			return currency === null
				? unknownMoney("the payment intent currency could not be read")
				: known(amount, currency);
		}
		if (collection === "payouts" && segments.length === 1) {
			return bodyMoney(body, "payout");
		}
		if (
			collection === "payouts" &&
			segments.length === 3 &&
			action === "process"
		) {
			return fromRecord(
				await lookupById(lookup, "payouts", id),
				["amount"],
				"payout",
			);
		}
		if (collection === "refunds" && segments.length === 1) {
			const intent = await lookupById(
				lookup,
				"payment_intents",
				body.payment_intent_id,
			);
			const currency = intent === null ? null : readCurrency(intent.currency);
			if (intent === null || currency === null) {
				return unknownMoney("the refunded payment intent could not be read");
			}
			if (!hasRawAmount) {
				const full = readAmount(intent.amount);
				return full === null || full < 0
					? unknownMoney("the payment intent has no amount")
					: known(full, currency);
			}
			const amount = readAmount(body.amount);
			return amount === null || amount < 0
				? unknownMoney("the refund amount is not an integer")
				: known(amount, currency);
		}
		if (
			collection === "refunds" &&
			segments.length === 3 &&
			action === "process"
		) {
			return fromRecord(
				await lookupById(lookup, "refunds", id),
				["amount"],
				"refund",
			);
		}
		if (collection === "credit_notes" && segments.length === 1) {
			const invoice = await lookupById(lookup, "invoices", body.invoice_id);
			const currency = invoice === null ? null : readCurrency(invoice.currency);
			if (currency === null) {
				return unknownMoney("the credited invoice could not be read");
			}
			const amount = !hasRawAmount
				? sumLines(body.lines)
				: readAmount(body.amount);
			return amount === null || amount < 0
				? unknownMoney("the credit note amount could not be worked out")
				: known(amount, currency);
		}
		if (
			collection === "customers" &&
			segments.length === 3 &&
			action === "balance_transactions"
		) {
			const amount = readAmount(body.amount);
			const currency = readCurrency(body.currency);
			return amount === null || currency === null
				? unknownMoney(
						"the balance transaction has no integer amount and currency",
					)
				: known(Math.abs(amount), currency);
		}
		if (
			collection === "invoices" &&
			segments.length === 3 &&
			action === "pay"
		) {
			const invoice = await lookupById(lookup, "invoices", id);
			const requested = readAmount(body.amount);
			if (requested !== null && requested >= 0) {
				const currency =
					invoice === null ? null : readCurrency(invoice.currency);
				return currency === null
					? unknownMoney("the invoice currency could not be read")
					: known(requested, currency);
			}
			return fromRecord(invoice, ["amount_remaining", "amount_due"], "invoice");
		}
		if (collection === "operator_approvals" && action === "approve") {
			return unknownMoney(
				"approving an operator approval runs a held money action",
			);
		}
		if (
			collection === "payment_receipts" &&
			(action === "credit" ||
				action === "resolve" ||
				action === "reassign_credit")
		) {
			return unknownMoney(
				"resolving a payment receipt can move a buyer's money",
			);
		}
	}

	if (hasRawAmount) {
		return bodyMoney(body, "request");
	}
	return { kind: "none" };
};
