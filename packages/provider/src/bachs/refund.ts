import type { PaymentMoney, RefundPort, RefundQueryInput } from "../contract";
import { decimalAmount, matchesAmount, readMoney } from "../payments/decimal";
import {
	conflictingEvidence,
	definePaymentLifecycle,
	incompleteEvidence,
} from "../payments/lifecycle";
import { type Connection, type Log, read } from "./client";
import { channelFor, methods } from "./methods";
import { query, unavailable, write } from "./operations";
import { matchesCharge, paidInFull, readCharge } from "./payment";
import {
	nonzero,
	payment,
	paymentId,
	type Refund,
	reference,
	refund,
} from "./records";

const lifecycle = definePaymentLifecycle({
	pending: "processing",
	failed: "failed",
	succeeded: "success",
	unknown: "incomplete_evidence",
});

async function originalPayment(
	connection: Connection,
	log: Log,
	signal: AbortSignal,
	id: string,
) {
	const detail = await read(
		connection,
		log,
		signal,
		`/payments/${id}`,
		payment,
	);
	if (detail.type !== "accepted") return detail;
	const record = detail.data;
	const charge = await readCharge(
		connection,
		log,
		signal,
		id,
		record.reference,
	);
	if (charge.type !== "accepted") return charge;
	const { money: total, source } = charge;
	const method =
		record.payment_method && channelFor(record.payment_method, record.currency);
	const channels = source.metadata.senly_channels;
	if (
		source.settlement_currency !== total.currency ||
		(record.settlement_currency &&
			record.settlement_currency !== total.currency) ||
		!method ||
		!channels.includes(method) ||
		!methods[method].refundable ||
		record.payment_id !== id ||
		!matchesCharge(connection, record, total, source.metadata) ||
		!paidInFull(record, total) ||
		record.status !== source.status ||
		!["succeeded", "partially_refunded", "refunded"].includes(record.status)
	)
		return { type: "mismatch" } as const;
	return {
		type: "accepted",
		total,
		refundable: record.is_refundable === true && record.status !== "refunded",
	} as const;
}

function returnedAmount(record: Refund, requested: PaymentMoney) {
	return record.status === "success"
		? record.refunded_amount != null &&
				matchesAmount(requested, record.refunded_amount)
		: !nonzero(record.refunded_amount);
}

function inconsistentRefund(record: Refund) {
	return (
		record.status === "processing" &&
		(record.completed_at != null || nonzero(record.refunded_amount))
	);
}

export function refunds(connection: Connection): RefundPort {
	return {
		async send(input, signal) {
			const request = write(connection, "refund", input, signal);
			const { money, destination, originalTransactionId } = input;
			if (
				destination !== undefined ||
				!reference.safeParse(input.reference).success ||
				!paymentId.safeParse(originalTransactionId).success
			)
				return request.refuse("invalid_request");
			const result = await originalPayment(
				connection,
				request.log,
				signal,
				originalTransactionId,
			);
			if (result.type === "denied") return request.refuse("FORBIDDEN");
			if (result.type === "not_found") return request.refuse("NOT_FOUND");
			if (result.type === "mismatch") return request.refuse("invalid_request");
			if (result.type !== "accepted") return request.notSent();
			if (
				!result.refundable ||
				result.total.currency !== money.currency ||
				result.total.amount < money.amount
			)
				return request.refuse("invalid_request");
			return request.send(
				{
					charge_id: originalTransactionId,
					reference: input.reference,
					amount: decimalAmount(money),
					fee_bearer: "org",
					idempotency_key: request.idempotencyKey,
				},
				refund,
				(data) => {
					if (
						!connection.owns(data) ||
						data.charge_id !== originalTransactionId ||
						data.reference !== input.reference ||
						(data.currency && data.currency !== money.currency) ||
						!matchesAmount(money, data.requested_amount) ||
						inconsistentRefund(data) ||
						!returnedAmount(data, money) ||
						lifecycle(data.status).status === "review"
					)
						return;
					return {
						type: "started",
						providerReference: data.refund_id,
					} as const;
				},
			);
		},
		query: query<RefundQueryInput>(
			connection,
			"refund",
			async (log, input, signal) => {
				const {
					providerReference: id,
					originalTransactionId,
					reference: ref,
				} = input;
				if (!id && !originalTransactionId) return { status: "pending" };
				if (
					originalTransactionId &&
					!paymentId.safeParse(originalTransactionId).success
				)
					return conflictingEvidence();
				const path = id
					? "/refunds/" + id
					: "/refunds/by-charge/" + originalTransactionId;
				const result = await read(connection, log, signal, path, refund);
				if (!id && result.type === "not_found") return { status: "pending" };
				if (result.type !== "accepted") return unavailable(log, result.type);
				const record = result.data;
				if (
					!connection.owns(record) ||
					(id && record.refund_id !== id) ||
					(originalTransactionId && record.charge_id !== originalTransactionId)
				)
					return conflictingEvidence();
				if (record.reference !== ref)
					return id ? conflictingEvidence() : { status: "pending" };
				const state = lifecycle(record.status);
				if (inconsistentRefund(record)) return conflictingEvidence();
				if (state.status !== "verify") return state;
				const parent = await originalPayment(
					connection,
					log,
					signal,
					record.charge_id,
				);
				if (parent.type === "mismatch") return conflictingEvidence();
				if (parent.type === "not_found") return incompleteEvidence();
				if (parent.type !== "accepted") return unavailable(log, parent.type);
				const { currency } = parent.total;
				const money = readMoney(record.requested_amount, currency);
				if (
					!money ||
					money.amount <= 0 ||
					money.amount > parent.total.amount ||
					(record.currency && record.currency !== currency) ||
					!returnedAmount(record, money)
				)
					return conflictingEvidence();
				const proof = {
					account: connection.account,
					reference: ref,
					providerReference: record.refund_id,
					money,
					originalTransactionId: record.charge_id,
				};
				if (state.outcome === "failed")
					return { ...proof, status: "failed", providerCode: "failed" };
				if (!record.completed_at) return incompleteEvidence();
				return {
					...proof,
					status: "succeeded",
					transactionId: record.refund_id,
					occurredAt: record.completed_at,
				};
			},
		),
	};
}
