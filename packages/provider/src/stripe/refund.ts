import { money } from "@senly/shared";

import type { RefundPort } from "../contract";
import {
	conflictingEvidence,
	definePaymentLifecycle,
	incompleteEvidence,
} from "../payments/lifecycle";
import type { Connection } from "./client";
import { createQuery, createSend } from "./operations";
import { intentId } from "./records";

const refundState = definePaymentLifecycle({
	pending: ["pending", "requires_action"],
	failed: ["failed", "canceled"],
	succeeded: "succeeded",
	unknown: "incomplete_evidence",
});

export function refunds(connection: Connection): RefundPort {
	const { records, config } = connection;
	return {
		send: createSend(
			connection,
			"refund",
			async (input, { api, checkOriginal, metadata, options }) => {
				const { originalTransactionId, reference } = input;
				if (
					input.destination !== undefined ||
					!intentId.safeParse(originalTransactionId).success
				)
					return { type: "refused", providerCode: "invalid_request" };

				const original = await api.paymentIntents.retrieve(
					originalTransactionId,
					{ expand: ["latest_charge"] },
				);
				if (!checkOriginal(input, original))
					return { type: "refused", providerCode: "unavailable" };

				const response = await api.refunds.create(
					{
						payment_intent: originalTransactionId,
						amount: input.money.amount,
						metadata,
					},
					options,
				);
				const { data } = records.refund.safeParse(response);
				if (
					!data ||
					data.metadata.senly_reference !== reference ||
					data.payment_intent !== originalTransactionId ||
					data.currency !== input.money.currency ||
					data.amount !== input.money.amount
				)
					return { type: "outcome_unknown" };
				return { type: "started", providerReference: data.id };
			},
		),

		query: createQuery(connection, "refund", async (api, id, reference) => {
			const { data } = records.refund.safeParse(await api.refunds.retrieve(id));
			if (!data) return incompleteEvidence();
			if (data.id !== id || data.metadata.senly_reference !== reference)
				return conflictingEvidence();

			const state = refundState(data.status);
			if (state.status !== "verify") return state;
			const proof = {
				account: config.accountId,
				reference,
				providerReference: id,
				originalTransactionId: data.payment_intent,
				money: money(data.amount, data.currency),
			};
			if (state.outcome === "failed")
				return { ...proof, status: "failed", providerCode: data.status };
			return {
				...proof,
				status: "succeeded",
				transactionId: data.id,
				occurredAt: data.created,
			};
		}),
	};
}
