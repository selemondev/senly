import * as z from "zod";

import type { OutboundPort, ProviderMode, RefundInput } from "../contract";
import {
	currencies,
	identifier,
	minorAmount,
	parsePayload,
	refundReference,
	rejectedRequest,
	wireAmount,
} from "./payload";

const endpoint = "https://api.paystack.co/refund";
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
const created = z.object({ status: z.literal(true), data: refund });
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
const incomplete = { status: "review", reason: "incomplete_evidence" } as const;
const conflict = { status: "review", reason: "conflicting_evidence" } as const;

export function paystackRefunds(
	mode: ProviderMode,
	account: string,
	headers: HeadersInit,
): OutboundPort<RefundInput> {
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
			const response = await fetch(endpoint, {
				method: "POST",
				headers,
				signal,
				redirect: "error",
				body: JSON.stringify({
					transaction: originalTransactionId,
					reference,
					currency: money.currency,
					amount,
				}),
			});
			if (response.status === 401 || response.status === 403)
				return { type: "refused", providerCode: String(response.status) };
			if (response.status === 400 && rejectedRequest(await response.text()))
				return { type: "refused", providerCode: "invalid_request" };
			if (!response.ok) return { type: "outcome_unknown" };
			const parsed = created.safeParse(parsePayload(await response.text()));
			if (!parsed.success) return { type: "outcome_unknown" };
			const row = parsed.data.data;
			if (
				row.domain !== mode ||
				row.integration !== account ||
				row.reference !== reference ||
				row.transaction !== originalTransactionId ||
				row.amount !== amount ||
				row.currency !== money.currency
			)
				return { type: "outcome_unknown" };
			return {
				type: "started",
				providerReference: reference,
				evidence: row.id,
			};
		},
		async query({ reference, providerReference, evidence }, signal) {
			if (
				!refundReference.safeParse(reference).success ||
				(providerReference !== null && providerReference !== reference)
			)
				return conflict;
			const response = await fetch(
				endpoint + "?reference=" + encodeURIComponent(reference),
				{
					headers,
					signal,
					redirect: "error",
				},
			);
			if (!response.ok)
				throw new Error("Paystack refund verification is unavailable.");
			const parsed = listed.safeParse(parsePayload(await response.text()));
			if (!parsed.success) return incomplete;
			const { data, meta } = parsed.data;
			if (data.length > 1 || (meta && meta.total !== data.length))
				return conflict;
			const row = data[0];
			if (!row) return { status: "not_found" };
			if (
				row.domain !== mode ||
				row.integration !== account ||
				row.reference !== reference ||
				evidence?.some((id) => id !== row.id)
			)
				return conflict;
			const amount = minorAmount(row);
			if (!Number.isSafeInteger(amount)) return conflict;
			if (row.status === "pending" || row.status === "processing")
				return { status: "pending" };
			const proof = {
				account,
				reference,
				providerReference: row.reference,
				originalTransactionId: row.transaction,
				money: { amount, currency: row.currency },
			};
			if (row.status === "failed")
				return { ...proof, status: "failed", providerCode: "failed" };
			const at = row.refunded_at ?? row.updatedAt ?? row.createdAt;
			if (row.status !== "processed" || !at) return incomplete;
			return {
				...proof,
				status: "succeeded",
				transactionId: row.id,
				occurredAt: new Date(at),
			};
		},
	};
}
