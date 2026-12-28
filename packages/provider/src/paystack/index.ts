import * as z from "zod";

import { definePaymentProvider, type QueryResult } from "../index";
import { paystackSettings } from "./catalog";
import { paystackErrors } from "./errors";
import {
	currencies,
	identifier,
	minorAmount,
	parsePayload,
	rejectedRequest,
	wireAmount,
} from "./payload";
import { paystackRefunds } from "./refund";
import { paystackCallbacks, routes } from "./webhook";

export { paystackErrors };

const minimumAmount = {
	NGN: 5000,
	GHS: 10,
	KES: 300,
	ZAR: 100,
	USD: 200,
	XOF: 1,
} as const satisfies Record<(typeof currencies)[number], number>;
const email = z.email();
const referencePattern = /^(?!\.{1,2}$)[a-zA-Z0-9.=-]+$/;
const checkout = z.object({
	status: z.literal(true),
	data: z.object({
		reference: z.string(),
		authorization_url: z.url({
			protocol: /^https$/,
			hostname: /^checkout\.paystack\.com$/,
		}),
	}),
});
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

export const paystack = definePaymentProvider({
	...paystackSettings,
	version: 1,
	methods: {
		card: {
			name: "Card",
			type: "card",
			currencies,
			minimumAmount,
			flow: "HOSTED",
		},
		mobile_money: {
			name: "Mobile money",
			type: "mobile_money",
			currencies: ["GHS", "KES", "XOF"],
			minimumAmount: {
				GHS: minimumAmount.GHS,
				KES: minimumAmount.KES,
				XOF: minimumAmount.XOF,
			},
			flow: "HOSTED",
		},
	},
	errors: paystackErrors,
	callbacks: routes,
	requiresHttps: true,
	create({ config, mode }) {
		const { secretKey, webhookSecret, callbackURL } = config;
		if (
			!secretKey.startsWith("sk_" + mode + "_") ||
			!/^sk_(test|live)_\S+$/.test(secretKey)
		)
			throw new TypeError("PAYSTACK_SECRET_KEY must match the payment mode.");
		if (webhookSecret && !/^whsec_\S+$/.test(webhookSecret))
			throw new TypeError("Invalid PAYSTACK_WEBHOOK_SECRET.");
		if (callbackURL) {
			const url = new URL(callbackURL);
			if (url.protocol !== "https:" || url.username || url.password)
				throw new TypeError(
					"Use an HTTPS PAYSTACK_CALLBACK_URL without credentials.",
				);
		}
		const account = config.integrationId.trim();
		if (!/^[1-9][0-9]*$/.test(account))
			throw new TypeError(
				"PAYSTACK_INTEGRATION_ID must be a positive integer.",
			);
		const headers = {
			Authorization: "Bearer " + secretKey,
			"Content-Type": "application/json",
		};
		return {
			account,
			callbacks: paystackCallbacks(mode, account, secretKey, webhookSecret),
			refund: paystackRefunds(mode, account, headers),
			preparePayer({ payer }) {
				if (!payer.email) return { kind: "needs_input", field: "email" };
				if (!email.safeParse(payer.email).success)
					return { kind: "refused", providerCode: "invalid_email" };
				return { kind: "ready", payer: { email: payer.email } };
			},
			collect: {
				async send({ money, reference, channel, payer }, signal) {
					if (!email.safeParse(payer.email).success)
						return { kind: "refused", providerCode: "invalid_email" };
					const amount = wireAmount(money);
					if (
						!referencePattern.test(reference) ||
						!Number.isSafeInteger(amount)
					)
						return { kind: "refused", providerCode: "invalid_request" };
					const response = await fetch(
						"https://api.paystack.co/transaction/initialize",
						{
							signal,
							method: "POST",
							headers,
							redirect: "error",
							body: JSON.stringify({
								email: payer.email,
								reference,
								amount: String(amount),
								currency: money.currency,
								channels: channel,
								callback_url: callbackURL,
							}),
						},
					);
					if (response.status === 401 || response.status === 403)
						return { kind: "refused", providerCode: String(response.status) };
					if (response.status === 400 && rejectedRequest(await response.text()))
						return { kind: "refused", providerCode: "invalid_request" };
					if (!response.ok) return { kind: "outcome_unknown" };
					const parsed = checkout.safeParse(
						parsePayload(await response.text()),
					);
					if (!parsed.success || parsed.data.data.reference !== reference)
						return { kind: "outcome_unknown" };
					const url = new URL(parsed.data.data.authorization_url);
					if (url.port || url.username || url.password)
						return { kind: "outcome_unknown" };
					return {
						kind: "started",
						providerReference: reference,
						nextAction: { type: "redirect", url: url.href },
					};
				},
				async query(
					{ reference, providerReference },
					signal,
				): Promise<QueryResult> {
					if (
						!referencePattern.test(reference) ||
						(providerReference !== null && providerReference !== reference)
					)
						return { status: "review", reason: "conflicting_evidence" };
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
					if (!parsed.success)
						return { status: "review", reason: "incomplete_evidence" };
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
						return { status: "review", reason: "conflicting_evidence" };
					if (
						[
							"abandoned",
							"pending",
							"queued",
							"processing",
							"ongoing",
						].includes(status)
					)
						return { status: "pending" };
					if (status !== "failed" && status !== "success")
						return { status: "review", reason: "conflicting_evidence" };
					const result = payment.safeParse(parsed.data.data);
					if (!result.success)
						return { status: "review", reason: "incomplete_evidence" };
					const { currency, channel, amount } = result.data;
					const minor = minorAmount({ currency, amount });
					if (!Number.isSafeInteger(minor))
						return { status: "review", reason: "conflicting_evidence" };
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
					if (!confirmed.success)
						return { status: "review", reason: "incomplete_evidence" };
					return {
						...proof,
						status: "succeeded",
						transactionId: confirmed.data.id,
						occurredAt: new Date(confirmed.data.paid_at),
					};
				},
			},
		};
	},
});
