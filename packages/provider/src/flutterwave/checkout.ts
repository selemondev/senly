import * as z from "zod";

import type {
	CollectInput,
	CollectPort,
	PaymentMoney,
	QueryResult,
} from "../contract";
import { decimalAmount, readMoney } from "../payments/decimal";
import {
	conflictingEvidence,
	definePaymentLifecycle,
	incompleteEvidence,
} from "../payments/lifecycle";
import { type Connection, request } from "./client";
import { type Channel, channelFor, paymentOption } from "./methods";
import { query, unavailable, write } from "./operations";
import {
	checkoutResponse,
	reference,
	type Transaction,
	transaction,
} from "./records";

const email = z.email();
export function preparePayer({ payer }: CollectInput) {
	if (!payer.email) return { type: "needs_input", field: "email" } as const;
	const result = email.safeParse(payer.email);
	return result.success
		? ({ type: "ready", payer: { email: result.data } } as const)
		: ({ type: "refused", providerCode: "invalid_email" } as const);
}

const lifecycle = definePaymentLifecycle({
	pending: ["pending", "processing", "failed"],
	failed: ["cancelled", "expired"],
	succeeded: "successful",
	unknown: "incomplete_evidence",
});

const refundMinimum: Partial<Record<PaymentMoney["currency"], number>> = {
	NGN: 10_000,
	KES: 1_000,
};
export function belowMinimum(money: PaymentMoney) {
	return money.amount < (refundMinimum[money.currency] ?? 1);
}

export function verifyPayment(
	connection: Connection,
	record: Transaction,
): QueryResult {
	const local = connection.localReference("collect", record.tx_ref);
	if (!local || record.account_id !== connection.account)
		return conflictingEvidence();
	const state = lifecycle(record.status);
	if (state.status !== "verify") return state;
	const { currency, amount, payment_type, created_at, charged_amount } = record;
	if (!currency || !amount || !payment_type) return incompleteEvidence();
	const channel = channelFor(payment_type, currency);
	const money = readMoney(amount, currency);
	if (!channel || !money || money.amount <= 0) return conflictingEvidence();
	const proof = {
		account: record.account_id,
		reference: local,
		providerReference: record.tx_ref,
		channel,
		money,
	};
	if (state.outcome === "failed")
		return { ...proof, status: "failed", providerCode: record.status };
	if (!record.flw_ref || !created_at || !charged_amount)
		return incompleteEvidence();
	const charged = readMoney(charged_amount, currency);
	if (!charged || charged.amount < money.amount) return conflictingEvidence();
	return {
		...proof,
		status: "succeeded",
		transactionId: record.id,
		occurredAt: created_at,
		refundable:
			!belowMinimum(money) &&
			!(connection.mode === "test" && channel === "card"),
	};
}

export function collection(connection: Connection): CollectPort<Channel> {
	const opened = checkoutResponse(connection.mode);
	return {
		async send(input, signal) {
			const { money, channel } = input;
			const operation = write(connection, "collect", money, signal);
			const payer = preparePayer(input);
			if (payer.type !== "ready") return operation.refuse("invalid_email");
			if (!reference.safeParse(input.reference).success)
				return operation.refuse("invalid_request");
			const tx_ref = connection.tag("collect", input.reference);
			const options = channel.map((key) => paymentOption(key, money.currency));
			if (options.includes(undefined))
				return operation.refuse("invalid_request");
			return operation.send(
				"/payments",
				{
					tx_ref,
					amount: decimalAmount(money),
					currency: money.currency,
					redirect_url: connection.config.redirectUrl,
					payment_options: options.join(", "),
					customer: { email: payer.payer.email },
				},
				opened,
				({ link }) =>
					({
						type: "started",
						providerReference: tx_ref,
						nextAction: { type: "redirect", url: link },
					}) as const,
			);
		},
		query: query(connection, "collect", async (log, input, signal) => {
			const tag = connection.tag("collect", input.reference);
			if (input.providerReference !== null && input.providerReference !== tag)
				return conflictingEvidence();
			const id = input.evidence?.[0];
			const path = id
				? `/transactions/${id}/verify`
				: "/transactions/verify_by_reference?tx_ref=" + encodeURIComponent(tag);
			const result = await request(connection, log, signal, path, transaction);
			if (result.type !== "accepted") return unavailable(log, result.type);
			if (result.data.tx_ref !== tag || (id && result.data.id !== id))
				return conflictingEvidence();
			return verifyPayment(connection, result.data);
		}),
	};
}
