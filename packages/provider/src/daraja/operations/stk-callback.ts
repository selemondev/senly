import * as z from "zod";

import type { CallbackRequest, PaymentMoney, QueryInput } from "../../index";
import { createEvidence, kes } from "../callbacks/evidence";
import { parseStkCallbackBody, stkCallbackSchema } from "../contracts";
import {
	formatDarajaTimestamp,
	parseDarajaDateTime,
	tryNormalizePhoneNumber,
} from "../protocol";

const identity = z.object({
	reference: z.string().min(1),
	checkout: z.string().min(1),
	merchant: z.string().min(1),
});
const record = z.discriminatedUnion("type", [
	identity.extend({
		type: z.literal("accepted"),
		requested: kes,
		phone: z.string(),
	}),
	identity.extend({
		type: z.literal("callback"),
		code: z.string(),
		money: kes.optional(),
		receipt: z.string().optional(),
		occurredAt: z.int().optional(),
		phone: z.string().optional(),
	}),
]);
type RecordData = z.output<typeof record>;
type Accepted = Extract<RecordData, { type: "accepted" }>;
type Notification = Extract<RecordData, { type: "callback" }>;

function mergeNotification(
	left: Notification,
	right: Notification,
): Notification | null {
	if (
		left.checkout !== right.checkout ||
		left.merchant !== right.merchant ||
		left.code !== right.code ||
		(left.money && right.money && left.money.amount !== right.money.amount) ||
		(left.phone && right.phone && left.phone !== right.phone) ||
		(left.receipt && right.receipt && left.receipt !== right.receipt) ||
		(left.occurredAt !== undefined &&
			right.occurredAt !== undefined &&
			left.occurredAt !== right.occurredAt)
	)
		return null;
	return {
		...left,
		money: left.money ?? right.money,
		phone: left.phone ?? right.phone,
		receipt: left.receipt ?? right.receipt,
		occurredAt: left.occurredAt ?? right.occurredAt,
	};
}

export function createStkEvidence(
	secret: string,
	scope: string,
	sourceIps: readonly string[],
) {
	const proof = createEvidence(
		{ secret, scope, sourceIps },
		"daraja-stk-v1",
		record,
	);
	const { digest, open, seal } = proof;
	const phoneKey = (reference: string, phone: string) =>
		digest("payer", JSON.stringify([reference, phone]));

	function read(input: QueryInput) {
		let accepted: Accepted | undefined;
		let callback: Notification | undefined;
		for (const value of new Set(input.evidence)) {
			const data = open(value);
			if (
				!data ||
				data.reference !== input.reference ||
				(input.providerReference !== null &&
					input.providerReference !== data.checkout)
			)
				return null;
			if (data.type === "accepted") {
				if (accepted) return null;
				accepted = data;
			} else {
				const merged = callback ? mergeNotification(callback, data) : data;
				if (!merged) return null;
				callback = merged;
			}
		}
		if (!accepted) return { accepted, callback };
		if (
			callback &&
			(accepted.checkout !== callback.checkout ||
				accepted.merchant !== callback.merchant ||
				(callback.phone && accepted.phone !== callback.phone))
		)
			return null;
		return { accepted, callback };
	}

	function receive(request: CallbackRequest) {
		const reference = proof.reference(request);
		if (!reference) return null;
		const raw = new TextDecoder("utf-8", { fatal: true }).decode(request.body);
		const body = stkCallbackSchema.parse(JSON.parse(raw));
		const items = body.Body.stkCallback.CallbackMetadata?.Item ?? [];
		if (new Set(items.map((item) => item.Name)).size !== items.length)
			return null;
		const payment = parseStkCallbackBody(body);
		if (!payment.checkout_request_id || !payment.merchant_request_id)
			return null;
		const phone =
			payment.phone_number && tryNormalizePhoneNumber(payment.phone_number);
		if (payment.phone_number !== undefined && !phone) return null;
		const date = payment.transaction_date;
		const at = date === undefined ? null : parseDarajaDateTime(date);
		if (
			date !== undefined &&
			(at === null || formatDarajaTimestamp(at) !== date)
		)
			return null;
		const evidence = seal({
			type: "callback",
			reference,
			checkout: payment.checkout_request_id,
			merchant: payment.merchant_request_id,
			code: String(payment.result_code),
			money: payment.amount
				? { amount: payment.amount, currency: "KES" }
				: undefined,
			phone: phone ? phoneKey(reference, phone) : undefined,
			receipt: payment.provider_receipt_number,
			occurredAt: at ?? undefined,
		});
		return {
			reference,
			evidence,
			eventId: digest("event", evidence),
			providerReference: payment.checkout_request_id,
		};
	}

	return {
		token: proof.token,
		accepted(
			reference: string,
			checkout: string,
			merchant: string,
			phone: string,
			requested: PaymentMoney,
		) {
			if (requested.currency !== "KES") throw new Error("Expected KES.");
			return seal({
				type: "accepted",
				reference,
				checkout,
				merchant,
				phone: phoneKey(reference, phone),
				requested: { amount: requested.amount, currency: requested.currency },
			});
		},
		read,
		verify(request: CallbackRequest) {
			try {
				return receive(request) !== null;
			} catch {
				return false;
			}
		},
		handle(request: CallbackRequest) {
			const event = receive(request);
			if (!event) throw new Error("Invalid Daraja callback.");
			const { reference, evidence, eventId, providerReference } = event;
			return {
				reference,
				evidence,
				eventId,
				facts: [{ type: "attempt_hint" as const, providerReference }],
				response: Response.json({ ResultCode: 0, ResultDesc: "Accepted" }),
			};
		},
	};
}

const stkCallbackSummarySchema = z.object({
	checkout_request_id: z.string(),
	provider_receipt_number: z.string().min(1).optional(),
});

type StkCallbackReport = z.output<typeof stkCallbackSummarySchema>;

const stkCallbackReport = (rawPayload: string): StkCallbackReport | null => {
	const payload: unknown = JSON.parse(rawPayload);
	const summary = stkCallbackSummarySchema.safeParse(payload);
	if (summary.success) return summary.data;
	if (!stkCallbackSchema.safeParse(payload).success) return null;
	const callback = parseStkCallbackBody(payload);
	return {
		checkout_request_id: callback.checkout_request_id,
		provider_receipt_number: callback.provider_receipt_number,
	};
};

export const stkCallbackReceiptNumber = (rawPayload: string): string | null =>
	stkCallbackReport(rawPayload)?.provider_receipt_number ?? null;
