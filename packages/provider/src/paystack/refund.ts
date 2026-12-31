import * as z from "zod";

import type { QueryInput, QueryResult, RefundPort } from "../contract";
import { conflictingEvidence, incompleteEvidence } from "../payments/lifecycle";
import type { Connection } from "./client";
import { lookup, write } from "./operations";
import {
	acceptedRefund,
	currencies,
	identifier,
	paymentMoney,
	type RefundPage,
	refundPage,
	refundReference,
	wireAmount,
} from "./records";
import { verify } from "./verification.machine";

const currency = z.enum(currencies);

function verifyRefund(
	connection: Connection,
	input: QueryInput,
	page: RefundPage,
): QueryResult {
	const { data, meta } = page;
	if (
		data.length > 1 ||
		(meta &&
			(meta.total !== data.length ||
				(meta.skipped ?? 0) !== 0 ||
				(meta.page ?? 1) !== 1 ||
				(meta.pageCount ?? 1) > 1 ||
				(meta.pageCount === 0 && data.length !== 0)))
	)
		return conflictingEvidence();

	const record = data[0];
	if (!record) return { status: "not_found" };
	const decision = verify(connection, input, record);
	if (decision.status !== "verify") return decision;
	const money = paymentMoney(record);
	if (!money) return conflictingEvidence();
	const proof = {
		account: record.integration,
		reference: record.reference,
		providerReference: record.reference,
		originalTransactionId: record.transaction.id,
		money,
	};
	if (decision.outcome === "failed")
		return { ...proof, status: "failed", providerCode: "failed" };
	const occurredAt =
		record.refunded_at ??
		record.updatedAt ??
		record.updated_at ??
		record.createdAt ??
		record.created_at;
	if (!occurredAt) return incompleteEvidence();
	return {
		...proof,
		status: "succeeded",
		transactionId: record.id,
		occurredAt,
	};
}

export function refunds(connection: Connection): RefundPort {
	return {
		async send(
			{ money, reference, originalTransactionId, destination },
			signal,
		) {
			const request = write(connection, "refund", money);
			const amount = wireAmount(money);
			if (
				destination !== undefined ||
				!amount ||
				!refundReference.safeParse(reference).success ||
				!identifier.safeParse(originalTransactionId).success ||
				!currency.safeParse(money.currency).success
			)
				return request.refuse("invalid_request");

			return request.send(
				{
					transaction: originalTransactionId,
					reference,
					amount,
					currency: money.currency,
				},
				acceptedRefund,
				signal,
				(data) => {
					if (
						data.domain !== connection.mode ||
						data.integration !== connection.account ||
						data.reference !== reference ||
						data.transaction.id !== originalTransactionId ||
						data.currency !== money.currency ||
						data.amount !== amount
					)
						return;
					return {
						type: "started",
						providerReference: reference,
						evidence: data.id,
					} as const;
				},
			);
		},
		query: lookup(connection, "refund", refundPage, verifyRefund),
	};
}
