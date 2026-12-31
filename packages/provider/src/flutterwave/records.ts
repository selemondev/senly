import * as z from "zod";

import type { ProviderMode } from "../contract";
import { isIdentifier } from "./catalog";
import { currencies } from "./methods";

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const exact = new Set([
	"id",
	"account_id",
	"AccountId",
	"amount",
	"charged_amount",
	"amount_refunded",
]);

export function payload<T>(bytes: Uint8Array, schema: z.ZodType<T>) {
	try {
		const record: unknown = JSON.parse(
			decoder.decode(bytes),
			(key, value, context?: { source?: string }) => {
				if (!exact.has(key) || !Number.isFinite(value)) return value;
				return (
					context?.source ??
					(Number.isSafeInteger(value) ? String(value) : null)
				);
			},
		);
		return schema.safeParse(record).data;
	} catch {
		return undefined;
	}
}

export const identifier = z.string().refine(isIdentifier);
export const reference = z
	.string()
	.max(128)
	.regex(/^[a-zA-Z0-9._=-]+$/);
const decimal = z
	.string()
	.max(32)
	.regex(/^\d+(?:\.\d+)?$/);
const currency = z.enum(currencies);
const timestamp = z.iso
	.datetime({ offset: true })
	.transform((value) => new Date(value))
	.pipe(z.date());

export function envelope<T>(data: z.ZodType<T>) {
	return z
		.object({ status: z.literal("success"), data })
		.transform((result) => result.data);
}

const hosted = /^https:\/\/([a-z0-9.-]+)\/v3\/hosted\/pay\/[a-zA-Z0-9_-]+$/;

export function checkoutResponse(mode: ProviderMode) {
	const link = z.string().refine((value) => {
		const host = hosted.exec(value)?.[1];
		return (
			host === "checkout.flutterwave.com" ||
			(mode === "test" && host === "checkout-v2.dev-flutterwave.com")
		);
	});
	return envelope(z.object({ link }));
}

export const transaction = envelope(
	z.object({
		id: identifier,
		account_id: identifier,
		tx_ref: z.string().min(1),
		flw_ref: z.string().min(1).optional(),
		status: z.string().min(1),
		currency: currency.optional(),
		amount: decimal.optional(),
		charged_amount: decimal.nullish(),
		payment_type: z.string().nullish(),
		created_at: timestamp.optional(),
	}),
);
export type Transaction = z.output<typeof transaction>;

const metadata = z.object({ disburse_status: z.string().nullish() });
const refundIdentity = z.object({
	id: identifier,
	account_id: identifier,
	flw_ref: z.string().min(1),
	amount_refunded: decimal,
	currency: currency.nullish(),
	comment: z.string().nullish(),
	comments: z.string().nullish(),
	destination: z.literal("payment_source").nullish(),
});
export type RefundIdentity = z.output<typeof refundIdentity>;
const refundFields = refundIdentity.extend({
	status: z.string().min(1),
	created_at: timestamp,
	meta: z
		.union([
			metadata,
			z
				.string()
				.transform((value) => {
					try {
						return JSON.parse(value);
					} catch {
						return undefined;
					}
				})
				.pipe(metadata),
		])
		.nullish(),
});
export type Refund = z.output<typeof refundFields>;
export const initiated = envelope(refundFields);
export const refund = z.union([
	initiated,
	refundFields.extend({ data: z.never().optional() }),
]);

export const refundPage = z.object({
	status: z.literal("success"),
	meta: z.object({
		page_info: z.object({
			total: z.int().nonnegative(),
			current_page: z.int().positive(),
			total_pages: z.int().nonnegative(),
			page_size: z.int().positive(),
		}),
	}),
	data: z.array(refundIdentity),
});
