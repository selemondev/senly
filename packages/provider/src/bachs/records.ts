import * as z from "zod";

import { type Channel, currencies, isChannel } from "./methods";

export const reference = z
	.string()
	.min(1)
	.max(128)
	.refine((value) => value.trim() === value && !/\p{Cc}/u.test(value));
export const checkoutId = z
	.string()
	.max(255)
	.regex(/^chk_[a-zA-Z0-9_-]+$/);
export const paymentId = z.union([
	z
		.string()
		.max(255)
		.regex(/^(?:ch|chrg|pay)_[a-zA-Z0-9_-]+$/),
	z.uuid(),
]);
export const refundId = z.union([
	z
		.string()
		.max(255)
		.regex(/^(?:rfnd|ref)_[a-zA-Z0-9_-]+$/),
	z.uuid(),
]);

const currency = z.enum(currencies);
const decimal = z
	.string()
	.max(32)
	.regex(/^\d+(?:\.\d+)?$/);
const timestamp = z.iso
	.datetime({ offset: true })
	.transform((value) => new Date(value))
	.pipe(z.date());

export function nonzero(value: string | null | undefined) {
	return value != null && /[1-9]/.test(value);
}

const channel = z.custom<Channel>(isChannel);
const channelList = z
	.string()
	.transform((value) => value.split(","))
	.pipe(z.array(channel).min(1))
	.refine((keys) => new Set(keys).size === keys.length);
const metadata = z.object({
	senly: z.string().regex(/^[a-f0-9]{64}$/),
	senly_channels: channelList,
});
const identity = z.object({
	organization_id: z.string().optional(),
	livemode: z.boolean().optional(),
	error_code: z.never().optional(),
});
export const account = identity.extend({
	id: z.string(),
	is_active: z.boolean(),
	enabled_payment_methods: z
		.record(
			z.string(),
			z.object({
				enabled: z.boolean(),
				currencies: z.record(z.string(), z.boolean()).nullish(),
			}),
		)
		.nullish(),
});
export type Account = z.output<typeof account>;

const checkout = identity.extend({
	checkout_id: checkoutId,
	reference,
	billing_currency: currency.nullish(),
	recurring: z.null().optional(),
	source_type: z.enum(["CHECKOUT_SESSION", "API"]).nullish(),
});
export const opened = checkout.extend({
	status: z.literal("open"),
	completed_at: z.null().optional(),
	payment_status: z
		.enum([
			"requires_payment_method",
			"requires_confirmation",
			"requires_action",
		])
		.nullish(),
	checkout_url: z
		.string()
		.regex(/^https:\/\/(?:sandbox-)?checkout\.bachs\.io\/c\/[a-zA-Z0-9_-]+$/),
	amount: decimal.optional(),
	currency: currency.optional(),
	metadata: metadata.optional(),
	charge: z.null().optional(),
});
const paymentFields = {
	amount: decimal,
	currency,
	status: z.string().min(1),
	payment_method: z.string().nullish(),
	billing_reason: z.literal("purchase").nullish(),
	subscription_id: z.null().optional(),
	amount_paid: decimal.nullish(),
	amount_remaining: decimal.nullish(),
	completed_at: timestamp.nullish(),
	meta: metadata.partial().nullish(),
};
const charge = identity
	.extend({
		...paymentFields,
		payment_id: paymentId.optional(),
		id: paymentId.optional(),
		charge_id: paymentId.optional(),
		reference: reference.nullish(),
		checkout_id: checkoutId.nullish(),
	})
	.transform((value, ctx) => {
		const id = value.payment_id ?? value.charge_id ?? value.id;
		if (
			!id ||
			[value.payment_id, value.charge_id, value.id].some((v) => v && v !== id)
		) {
			ctx.addIssue({
				code: "custom",
				message: "Expected one Bachs charge ID.",
			});
			return z.NEVER;
		}
		return { ...value, payment_id: id };
	});

export const session = checkout.extend({
	status: z.enum(["open", "completed", "expired", "cancelled"]),
	payment_status: z
		.enum([
			"requires_payment_method",
			"requires_confirmation",
			"requires_action",
			"processing",
			"succeeded",
			"failed",
			"canceled",
		])
		.nullish(),
	amount: decimal,
	currency,
	metadata,
	charge: charge.nullish(),
	payment_method: z.string().nullish(),
	completed_at: timestamp.nullish(),
});
export type Session = z.output<typeof session>;
export const payment = identity.extend({
	...paymentFields,
	payment_id: paymentId,
	checkout_id: checkoutId,
	reference,
	is_refundable: z.boolean().nullish(),
	settlement_currency: z.string().nullish(),
});
export type Payment = z.output<typeof payment>;
export const original = identity.extend({
	charge_id: paymentId,
	organization_id: z.string(),
	amount: decimal,
	currency,
	settlement_currency: z.string(),
	status: z.string(),
	metadata,
});

export const refund = identity.extend({
	refund_id: refundId,
	charge_id: paymentId,
	reference,
	status: z.string().min(1),
	requested_amount: decimal,
	refunded_amount: decimal.nullish(),
	currency: currency.nullish(),
	fee_bearer: z.literal("org").optional(),
	completed_at: timestamp.nullish(),
});
export type Refund = z.output<typeof refund>;
