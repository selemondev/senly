import * as z from "zod";

import type { OutboundPort, RefundInput } from "../contract";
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
	refundReference,
	wireAmount,
} from "./client";

const timestamp = z.iso.datetime({ offset: true });
const refund = z.object({
	id: identifier,
	integration: identifier,
	domain: z.enum(["test", "live"]),
	reference: refundReference,
	transaction: z.union([
		identifier,
		z.object({ id: identifier }).transform((value) => value.id),
	]),
	currency: z.enum(currencies),
	amount: z.int().positive(),
	status: z.string().min(1),
});
const createRefund = definePost("/refund", refund);
const listed = z.object({
	status: z.literal(true),
	data: z.array(
		refund.extend({
			refunded_at: timestamp.nullish(),
			updatedAt: timestamp.nullish(),
			createdAt: timestamp.optional(),
		}),
	),
	meta: z.object({ total: z.int().nonnegative() }).optional(),
});

const refundLifecycle = definePaymentLifecycle({
	pending: ["pending", "processing"],
	failed: "failed",
	succeeded: "processed",
	unknown: "incomplete_evidence",
});

const queryRefund = defineQuery({
	reference: refundReference,
	path: (reference) => "/refund?reference=" + reference,
	response: listed,
	unavailable: "Paystack refund verification is unavailable.",
	resolve({ data, meta }, { reference, evidence }, { mode, account }) {
		if (data.length > 1 || (meta && meta.total !== data.length))
			return conflictingEvidence();
		const verifiedRefund = data[0];
		if (!verifiedRefund) return { status: "not_found" };
		if (
			verifiedRefund.domain !== mode ||
			verifiedRefund.integration !== account ||
			verifiedRefund.reference !== reference ||
			evidence?.some((id) => id !== verifiedRefund.id)
		)
			return conflictingEvidence();
		const amount = minorAmount(verifiedRefund);
		if (!Number.isSafeInteger(amount)) return conflictingEvidence();
		const decision = refundLifecycle(verifiedRefund.status);
		if (decision.status !== "verify") return decision;
		const paymentDetails = {
			account,
			reference,
			providerReference: verifiedRefund.reference,
			originalTransactionId: verifiedRefund.transaction,
			money: { amount, currency: verifiedRefund.currency },
		};
		if (decision.outcome === "failed")
			return { ...paymentDetails, status: "failed", providerCode: "failed" };
		const refundedAt =
			verifiedRefund.refunded_at ??
			verifiedRefund.updatedAt ??
			verifiedRefund.createdAt;
		if (!refundedAt) return incompleteEvidence();
		return {
			...paymentDetails,
			status: "succeeded",
			transactionId: verifiedRefund.id,
			occurredAt: new Date(refundedAt),
		};
	},
});

export function createRefundPort(
	connection: Connection,
): OutboundPort<RefundInput> {
	const { mode, account, headers } = connection;
	return {
		async send(
			{ money, reference, originalTransactionId, destination },
			signal,
		) {
			const amount = wireAmount(money);
			if (
				destination !== undefined ||
				!refundReference.safeParse(reference).success ||
				!identifier.safeParse(originalTransactionId).success ||
				!Number.isSafeInteger(amount) ||
				!refund.shape.currency.safeParse(money.currency).success
			)
				return { type: "refused", providerCode: "invalid_request" };
			const result = await createRefund(
				headers,
				{
					transaction: originalTransactionId,
					reference,
					currency: money.currency,
					amount,
				},
				signal,
			);
			if (result.type !== "accepted") return result;
			const acceptedRefund = result.data;
			if (
				acceptedRefund.domain !== mode ||
				acceptedRefund.integration !== account ||
				acceptedRefund.reference !== reference ||
				acceptedRefund.transaction !== originalTransactionId ||
				acceptedRefund.amount !== amount ||
				acceptedRefund.currency !== money.currency
			)
				return { type: "outcome_unknown" };
			return {
				type: "started",
				providerReference: reference,
				evidence: acceptedRefund.id,
			};
		},
		query: queryRefund(connection),
	};
}
