import * as z from "zod";

import type { CollectInput, CollectPort, ProviderMode } from "../contract";
import {
	conflict,
	currencies,
	definePaystackPost,
	identifier,
	incomplete,
	minorAmount,
	parsePayload,
	wireAmount,
} from "./client";

const email = z.email();
const invalidEmail = {
	type: "refused",
	providerCode: "invalid_email",
} as const;
const referencePattern = /^(?!\.{1,2}$)[a-zA-Z0-9.=-]+$/;
const initialize = definePaystackPost(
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

export function paystackTransactions(
	mode: ProviderMode,
	account: string,
	headers: HeadersInit,
	callbackURL?: string,
): CollectPort {
	return {
		async send(input, signal) {
			const prepared = preparePayer(input);
			if (prepared.type !== "ready") return invalidEmail;
			const { money, reference, channel } = input;
			const amount = wireAmount(money);
			if (!referencePattern.test(reference) || !Number.isSafeInteger(amount))
				return { type: "refused", providerCode: "invalid_request" };
			const result = await initialize(
				headers,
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
		async query({ reference, providerReference }, signal) {
			if (
				!referencePattern.test(reference) ||
				(providerReference !== null && providerReference !== reference)
			)
				return conflict;
			const response = await fetch(
				"https://api.paystack.co/transaction/verify/" +
					encodeURIComponent(reference),
				{ headers, signal, redirect: "error" },
			);
			if (response.status === 404) return { status: "not_found" };
			if (!response.ok)
				throw new Error("Paystack verification is unavailable.");
			const body = parsePayload(await response.text());
			const parsed = transaction.safeParse(body);
			if (!parsed.success) return incomplete;
			const {
				domain,
				status,
				integration,
				reference: returned,
			} = parsed.data.data;
			if (
				domain !== mode ||
				returned !== reference ||
				(integration !== undefined && integration !== account)
			)
				return conflict;
			if (
				["abandoned", "pending", "queued", "processing", "ongoing"].includes(
					status,
				)
			)
				return { status: "pending" };
			if (status !== "failed" && status !== "success") return conflict;
			const result = payment.safeParse(parsed.data.data);
			if (!result.success) return incomplete;
			const { currency, channel, amount } = result.data;
			const minor = minorAmount({ currency, amount });
			if (!Number.isSafeInteger(minor)) return conflict;
			const proof = {
				reference,
				providerReference: returned,
				account,
				channel,
				money: { amount: minor, currency },
			};
			if (status === "failed")
				return { ...proof, status: "failed", providerCode: "failed" };
			const confirmed = receipt.safeParse(parsed.data.data);
			if (!confirmed.success) return incomplete;
			return {
				...proof,
				status: "succeeded",
				transactionId: confirmed.data.id,
				occurredAt: new Date(confirmed.data.paid_at),
			};
		},
	};
}
