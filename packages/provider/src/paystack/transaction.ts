import * as z from "zod";

import type {
	CollectInput,
	CollectPort,
	QueryInput,
	QueryResult,
} from "../contract";
import { conflictingEvidence, incompleteEvidence } from "../payments/lifecycle";
import type { Connection } from "./client";
import { lookup, write } from "./operations";
import {
	initialized,
	paymentMoney,
	type Transaction,
	transactionReference,
	verifiedTransaction,
	wireAmount,
} from "./records";
import { verify } from "./verification.machine";

const email = z.email();

export function preparePayer({ payer }: CollectInput) {
	if (!payer.email) return { type: "needs_input", field: "email" } as const;
	const result = email.safeParse(payer.email);
	if (!result.success)
		return { type: "refused", providerCode: "invalid_email" } as const;
	return { type: "ready", payer: { email: result.data } } as const;
}

function verifyPayment(
	connection: Connection,
	input: QueryInput,
	record: Transaction,
): QueryResult {
	const decision = verify(connection, input, record);
	if (decision.status !== "verify") return decision;

	const { reference, channel, currency, amount, id, paid_at } = record;
	if (!channel || !currency || !amount) return incompleteEvidence();
	const money = paymentMoney({ amount, currency });
	if (!money) return conflictingEvidence();
	const proof = {
		account: connection.account,
		channel,
		reference,
		providerReference: reference,
		money,
	};
	if (decision.outcome === "failed")
		return { ...proof, status: "failed", providerCode: "failed" };
	if (!id || !paid_at) return incompleteEvidence();
	return {
		...proof,
		status: "succeeded",
		transactionId: id,
		occurredAt: paid_at,
	};
}

export function collection(connection: Connection): CollectPort {
	return {
		async send(input, signal) {
			const { money, reference, channel } = input;
			const request = write(connection, "collect", money);
			const prepared = preparePayer(input);
			if (prepared.type !== "ready") return request.refuse("invalid_email");
			const amount = wireAmount(money);
			if (!transactionReference.safeParse(reference).success || !amount)
				return request.refuse("invalid_request");

			const tag = connection.tag(reference);
			return request.send(
				{
					email: prepared.payer.email,
					reference,
					amount: String(amount),
					currency: money.currency,
					channels: channel,
					metadata: JSON.stringify({ senly: tag }),
					callback_url: connection.config.callbackURL,
				},
				initialized,
				signal,
				(data) => {
					if (data.reference !== reference) return;
					return {
						type: "started",
						providerReference: reference,
						evidence: tag,
						nextAction: { type: "redirect", url: data.authorization_url },
					} as const;
				},
			);
		},
		query: lookup(connection, "collect", verifiedTransaction, verifyPayment),
	};
}
