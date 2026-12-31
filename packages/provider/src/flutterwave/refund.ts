import type { RefundPort } from "../contract";
import { decimalAmount, matchesAmount } from "../payments/decimal";
import { conflictingEvidence, incompleteEvidence } from "../payments/lifecycle";
import { belowMinimum, verifyPayment } from "./checkout";
import { type Connection, type Log, request } from "./client";
import { apiErrors } from "./errors";
import { query, unavailable, write } from "./operations";
import {
	identifier,
	initiated,
	reference,
	refund,
	type RefundIdentity,
	refundPage,
	transaction,
} from "./records";
import { verifyRefund } from "./refund.machine";

async function originalPayment(
	connection: Connection,
	log: Log,
	signal: AbortSignal,
	id: string,
) {
	const result = await request(
		connection,
		log,
		signal,
		`/transactions/${id}/verify`,
		transaction,
	);
	if (result.type !== "accepted") return result;
	const payment = verifyPayment(connection, result.data);
	if (
		payment.status !== "succeeded" ||
		payment.transactionId !== id ||
		!payment.channel ||
		!result.data.flw_ref
	)
		return { type: "mismatch" } as const;
	return {
		type: "accepted",
		account: payment.account,
		flwRef: result.data.flw_ref,
		total: payment.money,
		channel: payment.channel,
		refundable: payment.refundable,
	} as const;
}

type Payment = Extract<
	Awaited<ReturnType<typeof originalPayment>>,
	{ type: "accepted" }
>;

function matchesPayment(record: RefundIdentity, payment: Payment, tag: string) {
	return (
		record.account_id === payment.account &&
		record.flw_ref === payment.flwRef &&
		(!record.currency || record.currency === payment.total.currency) &&
		(!record.comment || record.comment === tag) &&
		(!record.comments || record.comments === tag)
	);
}

async function findRefund(
	connection: Connection,
	log: Log,
	signal: AbortSignal,
	payment: Payment,
	tag: string,
) {
	const ids = new Set<string>();
	let expected: number | undefined;
	let found: RefundIdentity | undefined;
	for (let page = 1; ; page++) {
		const path = `/refunds?flw_ref=${encodeURIComponent(payment.flwRef)}&page=${page}`;
		const result = await request(connection, log, signal, path, refundPage);
		if (result.type === "not_found" && page === 1)
			return { type: "missing" } as const;
		if (result.type !== "accepted") return result;
		const { data, meta } = result.data;
		const { current_page, total, total_pages, page_size } = meta.page_info;
		expected ??= total;
		if (
			current_page !== page ||
			(page - 1) * page_size !== ids.size ||
			total !== expected ||
			(total_pages !== Math.ceil(total / page_size) &&
				!(total === 0 && total_pages === 1)) ||
			data.length !== Math.min(page_size, total - ids.size)
		)
			return { type: "invalid" } as const;
		for (const record of data) {
			if (ids.has(record.id)) return { type: "invalid" } as const;
			ids.add(record.id);
			if (record.comment !== tag && record.comments !== tag) continue;
			if (found || !matchesPayment(record, payment, tag))
				return { type: "conflict" } as const;
			found = record;
		}
		if (page >= total_pages) {
			if (ids.size !== expected) return { type: "invalid" } as const;
			return found
				? ({ type: "found", record: found } as const)
				: ({ type: "missing" } as const);
		}
	}
}

export function refunds(connection: Connection): RefundPort {
	return {
		async send(input, signal) {
			const { money, originalTransactionId: id, destination } = input;
			const operation = write(connection, "refund", money, signal);
			if (
				destination !== undefined ||
				!identifier.safeParse(id).success ||
				!reference.safeParse(input.reference).success
			)
				return operation.refuse("invalid_request");
			if (belowMinimum(money)) return operation.refuse("below_minimum");
			const amount = Number(decimalAmount(money));
			if (!matchesAmount(money, String(amount)))
				return operation.refuse("invalid_request");
			const parent = await originalPayment(
				connection,
				operation.log,
				signal,
				id,
			);
			if (parent.type === "denied") return operation.refuse("credentials");
			if (parent.type === "mismatch" || parent.type === "not_found")
				return operation.refuse("refund_unavailable");
			if (parent.type !== "accepted") {
				const error = apiErrors.FLUTTERWAVE_REFUND_NOT_SENT;
				operation.log.warn(error.message, { outcome: "degraded", error });
				return { type: "not_sent", reason: "request_not_sent" };
			}
			if (
				!parent.refundable ||
				parent.total.currency !== money.currency ||
				parent.total.amount < money.amount
			)
				return operation.refuse("refund_unavailable");
			const tag = connection.tag("refund", input.reference);
			return operation.send(
				`/transactions/${id}/refund`,
				{
					amount,
					comments: tag,
					callbackurl: connection.webhook,
				},
				initiated,
				(record) => {
					if (
						!matchesPayment(record, parent, tag) ||
						!matchesAmount(money, record.amount_refunded)
					)
						return;
					return { type: "started", providerReference: record.id } as const;
				},
			);
		},
		query: query(connection, "refund", async (log, input, signal) => {
			const { originalTransactionId, providerReference, evidence = [] } = input;
			if (!originalTransactionId) return incompleteEvidence();
			let id = providerReference;
			let listed: RefundIdentity | undefined;
			if (
				!identifier.safeParse(originalTransactionId).success ||
				(id !== null && !identifier.safeParse(id).success) ||
				(id && evidence.length && evidence[0] !== id)
			)
				return conflictingEvidence();

			const parent = await originalPayment(
				connection,
				log,
				signal,
				originalTransactionId,
			);
			if (parent.type === "mismatch" || parent.type === "not_found")
				return conflictingEvidence();
			if (parent.type !== "accepted") return unavailable(log, parent.type);
			const tag = connection.tag("refund", input.reference);
			if (!id) {
				const result = await findRefund(connection, log, signal, parent, tag);
				if (result.type === "conflict") return conflictingEvidence();
				if (result.type === "missing") return { status: "pending" };
				if (result.type !== "found") return unavailable(log, result.type);
				listed = result.record;
				if (evidence.length && evidence[0] !== listed.id)
					return conflictingEvidence();
				id = listed.id;
			}
			const result = await request(
				connection,
				log,
				signal,
				"/refunds/" + id,
				refund,
			);
			if (result.type !== "accepted") return unavailable(log, result.type);
			const record = result.data;
			if (record.id !== id || !matchesPayment(record, parent, tag))
				return conflictingEvidence();
			const decision = verifyRefund(record, parent, listed);
			if (decision.status !== "verify") return decision;
			const proof = {
				account: record.account_id,
				reference: input.reference,
				providerReference: id,
				originalTransactionId,
				money: decision.money,
			};
			if (decision.outcome === "failed")
				return { ...proof, status: "failed", providerCode: "failed" };
			return {
				...proof,
				status: "succeeded",
				transactionId: record.id,
				occurredAt: record.created_at,
			};
		}),
	};
}
