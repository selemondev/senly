import { money } from "@senly/shared";
import * as z from "zod";

import type { PaymentMoney } from "../contract";
import { isHttpsRedirect, isText } from "../validation";
import { isIdentifier } from "./catalog";

export const currencies = ["NGN", "GHS", "KES", "ZAR", "USD", "XOF"] as const;
// Paystack sends 100 units per whole franc. Senly records XOF in francs.
const unitsPerFranc = 100;
export const maximumAmount = {
	XOF: Math.floor(Number.MAX_SAFE_INTEGER / unitsPerFranc),
};
export const identifier = z.string().refine(isIdentifier);
export const transactionReference = z
	.string()
	.regex(/^(?!\.{1,2}$)[a-zA-Z0-9.=-]+$/);
export const refundReference = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

const domain = z.enum(["test", "live"]);
const timestamp = z.iso
	.datetime({ offset: true })
	.transform((value) => new Date(value));
const units = z.object({
	amount: z.int().positive(),
	currency: z.enum(currencies),
});
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function parsePayload<T>(
	bytes: Uint8Array,
	schema: z.ZodType<T>,
): T | undefined {
	try {
		const payload = JSON.parse(
			decoder.decode(bytes),
			(key, value, context?: { source?: string }) => {
				if (!Number.isInteger(value)) return value;
				if (
					key === "id" ||
					key === "integration" ||
					key === "transaction" ||
					key === "refund_id"
				)
					return (
						context?.source ??
						(Number.isSafeInteger(value) ? String(value) : null)
					);
				if (
					key === "amount" &&
					context?.source &&
					!/^\d+$/.test(context.source)
				)
					return null;
				return value;
			},
		);
		return schema.safeParse(payload).data;
	} catch {
		return undefined;
	}
}

export function wireAmount({ amount, currency }: PaymentMoney) {
	const value = currency === "XOF" ? amount * unitsPerFranc : amount;
	return Number.isSafeInteger(value) ? value : undefined;
}

export function paymentMoney({ amount, currency }: z.output<typeof units>) {
	const minor = currency === "XOF" ? amount / unitsPerFranc : amount;
	return Number.isSafeInteger(minor) ? money(minor, currency) : undefined;
}

const tag = z.object({
	senly: z
		.string()
		.regex(/^[a-f0-9]{64}$/)
		.optional(),
});

const encodedTag = z
	.string()
	.transform((value) => {
		if (!value) return {};
		try {
			return JSON.parse(value);
		} catch {
			return null;
		}
	})
	.pipe(tag);
const metadata = z
	.union([tag, encodedTag])
	.nullish()
	.transform((value) => value ?? {});

export function envelope<T>(schema: z.ZodType<T>) {
	return z
		.object({ status: z.literal(true), data: schema })
		.transform(({ data }) => data);
}

export const initialized = envelope(
	z.object({
		reference: transactionReference,
		authorization_url: z
			.string()
			.refine(
				(value) =>
					isHttpsRedirect(value) &&
					new URL(value).host === "checkout.paystack.com",
			),
	}),
);

export const chargeIdentity = z.object({
	domain,
	integration: identifier.optional(),
	reference: transactionReference,
	id: identifier.optional(),
	metadata,
});

export const transaction = chargeIdentity.extend({
	status: z.string().min(1),
	...units.partial().shape,
	channel: z.string().min(1).nullish(),
	paid_at: timestamp.nullish(),
});

const original = z.object({
	id: identifier,
	integration: identifier.optional(),
	domain: domain.optional(),
	...units.partial().shape,
});

export const refund = units
	.extend({
		id: identifier,
		integration: identifier,
		domain,
		reference: refundReference,
		status: z.string().min(1),
		transaction: z.preprocess(
			(value) => (isText(value) ? { id: value } : value),
			original,
		),
		refunded_at: timestamp.nullish(),
		updatedAt: timestamp.nullish(),
		updated_at: timestamp.nullish(),
		createdAt: timestamp.nullish(),
		created_at: timestamp.nullish(),
	})
	.refine(({ transaction, integration, domain, currency, amount }) => {
		if (transaction.integration && transaction.integration !== integration)
			return false;
		if (transaction.domain && transaction.domain !== domain) return false;
		if (transaction.currency && transaction.currency !== currency) return false;
		if (transaction.amount === undefined) return true;
		return (
			transaction.currency === currency &&
			transaction.amount >= amount &&
			(currency !== "XOF" || transaction.amount % unitsPerFranc === 0)
		);
	});

export const acceptedRefund = envelope(refund);
export const verifiedTransaction = envelope(transaction);

export const refundPage = z.object({
	status: z.literal(true),
	data: z.array(refund),
	meta: z
		.object({
			total: z.int().nonnegative(),
			skipped: z.int().nonnegative().optional(),
			page: z.int().positive().optional(),
			pageCount: z.int().nonnegative().optional(),
		})
		.optional(),
});

export const refundHint = z.object({
	domain: domain.optional(),
	integration: identifier.optional(),
	refund_reference: refundReference.nullish(),
	reference: refundReference.nullish(),
	refund_id: identifier.optional(),
});

export type RefundPage = z.output<typeof refundPage>;
export type Transaction = z.output<typeof transaction>;
export type Refund = z.output<typeof refund>;
