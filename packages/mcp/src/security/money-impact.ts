import { z } from "zod";

import { matchMutation } from "./mutation-policy";
import type { MonetaryResolution } from "./policy-gate";

export interface MoneyRecord {
	readonly currency?: string;
	readonly amount?: number;
	readonly amount_remaining?: number;
	readonly amount_due?: number;
	readonly payment_method_id?: string | null;
	readonly supportsConfirmationPrecondition?: boolean;
	readonly supportsPayoutPrecondition?: boolean;
	readonly phone_number?: string | null;
}

export const MONEY_RECORD_SCHEMA = z.object({
	currency: z.string().optional(),
	amount: z.number().optional(),
	amount_remaining: z.number().optional(),
	amount_due: z.number().optional(),
	payment_method_id: z.string().nullish(),
	phone_number: z.string().nullish(),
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

	const route = matchMutation(method, request.path);
	if (!route) return unknownMoney("unclassified mutation");
	const { policy, id } = route;
	if (policy === "removeReporting") {
		return request.body === undefined
			? { kind: "none" }
			: unknownMoney("unexpected body on reporting deletion");
	}
	if (
		policy === "billing" ||
		policy === "access" ||
		policy === "administration"
	)
		return unknownMoney(`this ${policy} change requires review`);
	const parsedBody = MONEY_BODY_SCHEMA.safeParse(
		request.body === undefined ? {} : request.body,
	);
	if (!parsedBody.success) return unknownMoney("malformed monetary fields");
	const body = parsedBody.data;
	const hasRawAmount = body.amount !== undefined;
	switch (policy) {
		case "intent": {
			return bodyMoney(body, "payment intent");
		}
		case "confirm": {
			return fromRecord(
				await lookupById(lookup, "payment_intents", id),
				["amount"],
				"payment intent",
			);
		}
		case "reversal": {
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
		case "payout": {
			return bodyMoney(body, "payout");
		}
		case "processPayout": {
			return fromRecord(
				await lookupById(lookup, "payouts", id),
				["amount"],
				"payout",
			);
		}
		case "refund": {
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
		case "processRefund": {
			return fromRecord(
				await lookupById(lookup, "refunds", id),
				["amount"],
				"refund",
			);
		}
		case "credit": {
			if (hasRawAmount && body.lines !== undefined)
				return unknownMoney("ambiguous credit note amount");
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
		case "balance": {
			const amount = readAmount(body.amount);
			const currency = readCurrency(body.currency);
			return amount === null || currency === null
				? unknownMoney(
						"the balance transaction has no integer amount and currency",
					)
				: known(Math.abs(amount), currency);
		}
		case "pay": {
			const invoice = await lookupById(lookup, "invoices", id);
			const requested = readAmount(body.amount);
			if (hasRawAmount) {
				if (requested === null || requested < 0)
					return unknownMoney("invalid invoice payment amount");
				const currency =
					invoice === null ? null : readCurrency(invoice.currency);
				return currency === null
					? unknownMoney("the invoice currency could not be read")
					: known(requested, currency);
			}
			return fromRecord(invoice, ["amount_remaining", "amount_due"], "invoice");
		}
	}
};

interface PreparedMutation {
	money: MonetaryResolution;
	body: unknown;
	refusal?: string;
}

// Resolve and bind from the same lookup. A second GET cannot protect the interval
// between authorization and the database update.
export const prepareMutation = async (
	request: MoneyRequest,
	lookup: MoneyRecordLookup,
): Promise<PreparedMutation> => {
	let record: MoneyRecord | undefined;
	const money = await resolveMonetaryImpact(request, async (path) => {
		const found = await lookup(path);
		record = found ?? undefined;
		return found;
	});
	const original = { money, body: request.body };
	const policy = matchMutation(
		request.method.toUpperCase(),
		request.path,
	)?.policy;
	if (
		!policy ||
		policy === "billing" ||
		policy === "access" ||
		policy === "administration" ||
		policy === "removeReporting"
	)
		return original;
	if (money.kind !== "known" || money.impacts.length !== 1)
		return {
			...original,
			refusal: "The operation has no verifiable amount and currency.",
		};
	if (
		policy !== "pay" &&
		policy !== "refund" &&
		policy !== "confirm" &&
		policy !== "payout"
	)
		return original;
	const parsed = z
		.record(z.string(), z.unknown())
		.safeParse(request.body === undefined ? {} : request.body);
	if (!parsed.success)
		return { ...original, refusal: "The operation needs a JSON object." };
	const body = parsed.data;
	const { amountMinorUnits: amount, currency } = money.impacts[0]!;
	if (policy === "payout") {
		const customerId = z.string().regex(ID_PATTERN).safeParse(body.customer_id);
		const customer = customerId.success
			? await lookupById(lookup, "customers", customerId.data)
			: null;
		if (!customer?.supportsPayoutPrecondition || !customer.phone_number)
			return {
				...original,
				refusal:
					"Cannot verify the customer phone number and conditional payout support.",
			};
		if (
			body.expected_phone_number !== undefined &&
			body.expected_phone_number !== customer.phone_number
		)
			return {
				...original,
				refusal: "The requested payout recipient has changed.",
			};
		return {
			money,
			body: { ...body, expected_phone_number: customer.phone_number },
		};
	}
	if (policy === "confirm") {
		if (!record?.supportsConfirmationPrecondition)
			return {
				...original,
				refusal:
					"The billing server does not advertise conditional confirmation.",
			};
		if (!body.payment_method && !body.phone_number)
			return {
				...original,
				refusal: "Supply the payment method or phone number to confirm.",
			};
		if (Object.hasOwn(body, "expected_money")) {
			const expected = z
				.object({ amount: z.int(), currency: z.string() })
				.safeParse(body.expected_money);
			if (
				!expected.success ||
				expected.data.amount !== amount ||
				expected.data.currency !== currency
			)
				return {
					...original,
					refusal: "The requested confirmation terms have changed.",
				};
		}
		return { money, body: { ...body, expected_money: { amount, currency } } };
	}
	if (policy === "pay") {
		const paymentMethod = body.payment_method_id ?? record?.payment_method_id;
		if (!z.string().regex(ID_PATTERN).safeParse(paymentMethod).success)
			return {
				...original,
				refusal:
					"Supply the invoice payment method ID before authorizing payment.",
			};
		return {
			money,
			body: { ...body, amount, payment_method_id: paymentMethod },
		};
	}
	return { money, body: { ...body, amount } };
};
