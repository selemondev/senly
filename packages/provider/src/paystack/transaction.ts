import * as z from "zod";

import type { CollectInput, CollectPort } from "../contract";
import {
	conflictingEvidence,
	incompleteEvidence,
	definePaymentLifecycle,
} from "../payments/lifecycle";
import {
	type Connection,
	currencies,
	definePost,
	identifier,
	defineQuery,
	minorAmount,
	wireAmount,
} from "./client";

const email = z.email();
const invalidEmail = {
	type: "refused",
	providerCode: "invalid_email",
} as const;
const transactionReference = z.string().regex(/^(?!\.{1,2}$)[a-zA-Z0-9.=-]+$/);
const initialize = definePost(
	"/transaction/initialize",
	z.object({
		reference: z.string(),
		authorization_url: z.url({
			protocol: /^https$/,
			hostname: /^checkout\.paystack\.com$/,
		}),
	}),
);
const transaction = z.object({
	status: z.literal(true),
	data: z.looseObject({
		domain: z.enum(["test", "live"]),
		integration: z.string().optional(),
		reference: z.string(),
		status: z.string(),
	}),
});
const payment = transaction.shape.data.extend({
	channel: z.string().min(1),
	currency: z.enum(currencies),
	amount: z.int().positive(),
});
const receipt = payment.extend({
	id: identifier,
	paid_at: z.iso.datetime({ offset: true }),
});

export function preparePayer({ payer }: CollectInput) {
	if (!payer.email) return { type: "needs_input", field: "email" } as const;
	const parsed = email.safeParse(payer.email);
	if (!parsed.success) return invalidEmail;
	return { type: "ready", payer: { email: parsed.data } } as const;
}

const paymentLifecycle = definePaymentLifecycle({
	pending: ["abandoned", "pending", "queued", "processing", "ongoing"],
	failed: "failed",
	succeeded: "success",
	unknown: "conflicting_evidence",
});

const queryTransaction = defineQuery({
	reference: transactionReference,
	path: (reference) => "/transaction/verify/" + reference,
	response: transaction,
	notFoundOn404: true,
	unavailable: "Paystack verification is unavailable.",
	resolve({ data }, { reference }, { mode, account }) {
		const { domain, status, integration, reference: verifiedReference } = data;
		if (
			domain !== mode ||
			verifiedReference !== reference ||
			(integration !== undefined && integration !== account)
		)
			return conflictingEvidence();
		const decision = paymentLifecycle(status);
		if (decision.status !== "verify") return decision;
		const result = payment.safeParse(data);
		if (!result.success) return incompleteEvidence();
		const { currency, channel, amount } = result.data;
		const amountMinorUnits = minorAmount({ currency, amount });
		if (!Number.isSafeInteger(amountMinorUnits)) return conflictingEvidence();
		const paymentDetails = {
			reference,
			providerReference: verifiedReference,
			account,
			channel,
			money: { amount: amountMinorUnits, currency },
		};
		if (decision.outcome === "failed")
			return { ...paymentDetails, status: "failed", providerCode: "failed" };
		const confirmed = receipt.safeParse(data);
		if (!confirmed.success) return incompleteEvidence();
		return {
			...paymentDetails,
			status: "succeeded",
			transactionId: confirmed.data.id,
			occurredAt: new Date(confirmed.data.paid_at),
		};
	},
});

export function createCollectionPort(
	connection: Connection,
	callbackURL?: string,
): CollectPort {
	return {
		async send(input, signal) {
			const prepared = preparePayer(input);
			if (prepared.type !== "ready") return invalidEmail;
			const { money, reference, channel } = input;
			const amount = wireAmount(money);
			if (
				!transactionReference.safeParse(reference).success ||
				!Number.isSafeInteger(amount)
			)
				return { type: "refused", providerCode: "invalid_request" };
			const result = await initialize(
				connection.headers,
				{
					email: prepared.payer.email,
					reference,
					amount: String(amount),
					currency: money.currency,
					channels: channel,
					callback_url: callbackURL,
				},
				signal,
			);
			if (result.type !== "accepted") return result;
			if (result.data.reference !== reference)
				return { type: "outcome_unknown" };
			const url = new URL(result.data.authorization_url);
			if (url.port || url.username || url.password)
				return { type: "outcome_unknown" };
			return {
				type: "started",
				providerReference: reference,
				nextAction: { type: "redirect", url: url.href },
			};
		},
		query: queryTransaction(connection),
	};
}
