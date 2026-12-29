import { money } from "@senly/shared";
import * as z from "zod";

import type { ProviderMode } from "../contract";

export const currencies = ["USD", "EUR", "GBP"] as const;
export const reference = z
	.string()
	.min(1)
	.max(200)
	.refine((value) => value.trim() === value && !/\p{Cc}/u.test(value));
export const intentId = z
	.string()
	.max(255)
	.regex(/^pi_[a-zA-Z0-9]+$/);
export const refundId = z
	.string()
	.max(255)
	.regex(/^re_[a-zA-Z0-9]+$/);

const amount = z.int().positive();
const currency = z
	.string()
	.regex(/^[a-z]{3}$/)
	.toUpperCase()
	.pipe(z.enum(currencies));
const created = z
	.int()
	.positive()
	.max(8_640_000_000_000)
	.transform((time) => new Date(time * 1000));
const lastResponse = z.object({ statusCode: z.literal(200) });

export const account = z.object({
	lastResponse,
	object: z.literal("account"),
	id: z.string().regex(/^acct_[a-zA-Z0-9]+$/),
	charges_enabled: z.boolean(),
	capabilities: z.object({ card_payments: z.string().optional() }).optional(),
});

interface Owner {
	senly_account: string;
	senly_registration: string;
	senly_scope: string;
}

export function createRecords(
	owner: Owner,
	mode: ProviderMode,
	checkoutDomain?: string,
) {
	const metadata = z.object({
		senly_account: z.literal(owner.senly_account),
		senly_registration: z.literal(owner.senly_registration),
		senly_scope: z.literal(owner.senly_scope),
		senly_reference: reference,
	});
	const livemode = z.literal(mode === "live");
	const sessionId = z
		.string()
		.max(255)
		.regex(
			mode === "live" ? /^cs_live_[a-zA-Z0-9]+$/ : /^cs_test_[a-zA-Z0-9]+$/,
		);
	const checkoutHint = z.object({
		object: z.literal("checkout.session"),
		id: sessionId,
		mode: z.literal("payment"),
		livemode,
		metadata,
		client_reference_id: reference,
	});
	const session = checkoutHint.extend({
		lastResponse,
		amount_total: amount,
		currency,
		status: z.enum(["open", "complete", "expired"]),
		payment_status: z.enum(["paid", "unpaid", "no_payment_required"]),
		payment_intent: z.unknown().optional(),
	});
	const opened = session.extend({
		status: z.literal("open"),
		payment_status: z.literal("unpaid"),
		url: z.url({ protocol: /^https$/ }).refine((value) => {
			const url = new URL(value);
			return (
				!url.username &&
				!url.password &&
				!url.port &&
				(url.hostname === "checkout.stripe.com" ||
					url.hostname === checkoutDomain?.toLowerCase())
			);
		}),
	});

	const intent = z.object({
		object: z.literal("payment_intent"),
		id: intentId,
		livemode,
		metadata,
		currency,
	});
	const canceled = intent.extend({
		status: z.literal("canceled"),
		amount_received: z.literal(0),
		latest_charge: z.union([
			z.null(),
			z.object({
				object: z.literal("charge"),
				livemode,
				paid: z.literal(false),
				captured: z.literal(false),
				status: z.literal("failed"),
				payment_intent: intentId,
			}),
		]),
	});
	const captured = intent.extend({
		status: z.literal("succeeded"),
		amount_received: amount,
		latest_charge: z.object({
			object: z.literal("charge"),
			id: z
				.string()
				.max(255)
				.regex(/^ch_[a-zA-Z0-9]+$/),
			livemode,
			payment_intent: intentId,
			status: z.literal("succeeded"),
			paid: z.literal(true),
			captured: z.literal(true),
			payment_method_details: z.object({ type: z.literal("card") }),
			disputed: z.boolean(),
			refunded: z.boolean(),
			amount_refunded: z.int().nonnegative(),
			amount_captured: amount,
			currency,
			created,
		}),
	});
	function consistent({
		id,
		currency,
		amount_received,
		latest_charge: charge,
	}: z.output<typeof captured>) {
		return (
			charge.payment_intent === id &&
			charge.currency === currency &&
			charge.amount_captured === amount_received &&
			charge.amount_refunded <= charge.amount_captured
		);
	}
	const refundHint = z.object({
		object: z.literal("refund"),
		id: refundId,
		metadata,
	});
	const refund = refundHint.extend({
		lastResponse,
		payment_intent: intentId,
		created,
		amount,
		currency,
		status: z.string().min(1),
	});

	return {
		sessionId,
		checkoutHint,
		refundHint,
		opened,
		session: session.transform((data) => ({
			...data,
			money: money(data.amount_total, data.currency),
		})),
		canceled,
		capture: captured.refine(consistent),
		original: captured.extend({ lastResponse }).refine(consistent),
		refund,
	};
}

type Records = ReturnType<typeof createRecords>;
export type Session = z.output<Records["session"]>;
export type Capture = z.output<Records["capture"]>;
