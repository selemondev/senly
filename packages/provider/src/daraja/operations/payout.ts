import * as z from "zod";

import type { OutboundPort, PayoutInput } from "../../index";
import {
	conflictingEvidence,
	incompleteEvidence,
} from "../../payments/lifecycle";
import {
	createEvidence,
	defineResultQuery,
	kesMoneySchema,
	outboundIdentitySchema,
} from "../callbacks/evidence";
import { payoutLifecycle, payoutResult } from "../callbacks/payout";
import { resultCallback } from "../callbacks/result";
import type { Connection } from "../http/connection";
import { validTransaction } from "../protocol/money";
import { tryNormalizePhoneNumber } from "../protocol/phone";
import { payoutBalanceFacts } from "./balance";
import { query, send } from "./dispatch";

const acknowledgementSchema = outboundIdentitySchema.extend({
	type: z.literal("accepted"),
	destination: z.string().min(1),
	money: kesMoneySchema,
});
const notificationSchema = outboundIdentitySchema.extend({
	type: z.literal("result"),
	code: z.string(),
	conflictingReceipt: z.literal(true).optional(),
	recipient: z.string().nullable(),
	transactionId: z.string().optional(),
	money: kesMoneySchema.optional(),
	occurredAt: z.int().optional(),
});
const payoutEvidenceSchema = z.discriminatedUnion("type", [
	acknowledgementSchema,
	notificationSchema,
]);

export function createPayout(input: Connection, url?: string) {
	const { client, account } = input;
	const callbackEvidence = createEvidence(
		input,
		"daraja-payout-v1",
		payoutEvidenceSchema,
	);
	const recipientKey = (reference: string, phone: string) =>
		callbackEvidence.digest("recipient", JSON.stringify([reference, phone]));
	const result = resultCallback(
		!!url,
		callbackEvidence,
		(parsed, reference) => {
			const record = payoutResult(parsed);
			const { payment, recipient } = record;
			if (
				!record.valid ||
				record.isQuery ||
				payment.originator_conversation_id !== reference
			)
				return null;
			const providerReference = payment.conversation_id;
			const evidence = callbackEvidence.seal({
				type: "result",
				reference,
				providerReference,
				code: record.code,
				conflictingReceipt: record.conflictingReceipt || undefined,
				transactionId: payment.transaction_receipt,
				recipient: recipient ? recipientKey(reference, recipient) : null,
				money: payment.amount
					? { amount: payment.amount, currency: "KES" }
					: undefined,
				occurredAt: payment.completed_at,
			});
			return {
				evidence,
				eventId: callbackEvidence.digest("event", evidence),
				facts: [
					{ type: "payout_hint", providerReference },
					...(record.code === "0" &&
					payment.amount &&
					payment.transaction_receipt &&
					recipient
						? payoutBalanceFacts(account, payment)
						: []),
				],
			};
		},
	);
	const payout: OutboundPort<PayoutInput> = {
		send: send(
			input,
			"payout",
			async ({ reference, destination, money }, signal) => {
				const phone = tryNormalizePhoneNumber(destination);
				if (!phone) return { type: "refused", providerCode: "2040" };
				if (!validTransaction(money))
					return { type: "refused", providerCode: "2" };
				if (
					!url ||
					!reference ||
					reference !== reference.trim() ||
					reference.length > 100
				)
					return { type: "not_sent", reason: "request_not_sent" };
				const acknowledgement = await client.b2cPayment(
					{
						originator_conversation_id: reference,
						phone_number: phone,
						amount: money.amount,
						command_id: "BusinessPayment",
						remarks: "Payout",
						...result.urls(url, reference),
					},
					{ signal },
				);
				if (acknowledgement.OriginatorConversationID !== reference)
					return { type: "outcome_unknown" };
				const providerReference = acknowledgement.ConversationID;
				return {
					type: "started",
					providerReference,
					evidence: callbackEvidence.seal({
						type: "accepted",
						reference,
						providerReference,
						destination,
						money: { amount: money.amount, currency: money.currency },
					}),
				};
			},
		),
		query: query(
			input,
			"payout",
			defineResultQuery<
				z.output<typeof acknowledgementSchema>,
				z.output<typeof notificationSchema>
			>(callbackEvidence.open, (accepted, notification) => {
				const { reference, providerReference, destination, money } = accepted;
				const phone = tryNormalizePhoneNumber(destination);
				if (
					!phone ||
					(notification.recipient &&
						notification.recipient !== recipientKey(reference, phone))
				)
					return conflictingEvidence();
				const payoutDetails = {
					account,
					reference,
					providerReference,
					destination,
					money,
				};
				const { code, transactionId, occurredAt } = notification;
				const decision = payoutLifecycle(code);
				if (decision.status !== "verify") return decision;
				if (decision.outcome === "failed") {
					if (
						notification.conflictingReceipt ||
						notification.money ||
						occurredAt !== undefined
					)
						return conflictingEvidence();
					return { ...payoutDetails, status: "failed", providerCode: code };
				}
				if (
					!notification.money ||
					!transactionId ||
					!notification.recipient ||
					occurredAt === undefined
				)
					return incompleteEvidence();
				return {
					...payoutDetails,
					status: "succeeded",
					transactionId,
					occurredAt: new Date(occurredAt),
				};
			}),
		),
	};
	return { payout: url ? payout : undefined, callback: result.callback };
}
