import * as z from "zod";

import type { OutboundPort, PayoutInput, QueryResult } from "../index";
import { payoutBalanceFacts } from "./balance";
import type { createDarajaClient } from "./client";
import { parseB2CResult } from "./contracts";
import { darajaErrors } from "./errors";
import { createEvidence } from "./evidence";
import {
	DARAJA_MAX_TRANSACTION_MINOR_UNITS,
	formatDarajaTimestamp,
	isWholeShillingAmount,
	tryNormalizePhoneNumber,
} from "./protocol";
import { resultCallback } from "./result";

const finalFailures = new Set<string>([
	darajaErrors.payoutInsufficientBalance().code,
	darajaErrors.payoutAmountRejected().code,
	darajaErrors.payoutLimitExceeded().code,
	darajaErrors.payoutNotAccepted().code,
	darajaErrors.payoutInitiatorRejected().code,
	darajaErrors.payoutRecipientRejected().code,
	darajaErrors.payoutCredentialLocked().code,
]);

const identity = z.object({
	reference: z.string().min(1),
	providerReference: z.string().min(1),
});
const kes = z.object({
	amount: z.int().positive(),
	currency: z.literal("KES"),
});
const record = z.discriminatedUnion("kind", [
	identity.extend({
		kind: z.literal("accepted"),
		destination: z.string().min(1),
		money: kes,
	}),
	identity.extend({
		kind: z.literal("result"),
		code: z.string(),
		recipient: z.string().nullable(),
		transactionId: z.string().optional(),
		money: kes.optional(),
		occurredAt: z.int().optional(),
	}),
]);
type Evidence = z.infer<typeof record>;
const conflict = { status: "review", reason: "conflicting_evidence" } as const;
const incomplete = { status: "review", reason: "incomplete_evidence" } as const;

export function createPayout(input: {
	client: Pick<ReturnType<typeof createDarajaClient>, "b2cPayment">;
	account: string;
	url?: string;
	secret: string;
	scope: string;
	sourceIps: readonly string[];
	unsent: WeakSet<object>;
}) {
	const { client, url, account } = input;
	const proof = createEvidence(
		input.secret,
		input.scope,
		input.sourceIps,
		"daraja-payout-v1",
		record,
	);
	const recipientKey = (reference: string, phone: string) =>
		proof.digest("recipient", JSON.stringify([reference, phone]));
	const result = resultCallback(!!url, proof, (parsed, reference) => {
		const payment = parseB2CResult(parsed);
		const {
			TransactionAmount,
			TransactionReceipt,
			TransactionCompletedDateTime,
			Currency,
		} = payment.result_parameters;
		if (
			payment.originator_conversation_id !== reference ||
			(Currency !== undefined && Currency !== "KES") ||
			(TransactionReceipt &&
				payment.transaction_id &&
				TransactionReceipt !== payment.transaction_id) ||
			(TransactionAmount !== undefined && !payment.amount)
		)
			return null;
		if (TransactionCompletedDateTime) {
			const compact = TransactionCompletedDateTime.replace(
				/^(\d{2})\.(\d{2})\.(\d{4})\s+(\d{2}):(\d{2}):(\d{2})$/,
				"$3$2$1$4$5$6",
			);
			if (
				payment.completed_at === undefined ||
				formatDarajaTimestamp(payment.completed_at) !== compact
			)
				return null;
		}
		const shown = payment.receiver_party_public_name?.split(/\s+-\s+/, 1)[0];
		const recipient = shown && tryNormalizePhoneNumber(shown);
		if (shown && !recipient) return null;
		const providerReference = payment.conversation_id;
		const evidence = proof.seal({
			kind: "result",
			reference,
			providerReference,
			code: String(parsed.Result.ResultCode),
			transactionId: payment.transaction_receipt,
			recipient: recipient ? recipientKey(reference, recipient) : null,
			money: payment.amount
				? { amount: payment.amount, currency: "KES" }
				: undefined,
			occurredAt: payment.completed_at,
		});
		return {
			evidence,
			eventId: proof.digest("event", evidence),
			facts: [
				{ kind: "payout_hint", providerReference },
				...payoutBalanceFacts(account, payment),
			],
		};
	});
	const payout: OutboundPort<PayoutInput> = {
		async send({ reference, destination, money }, signal) {
			const phone = tryNormalizePhoneNumber(destination);
			if (!phone) return { kind: "refused", providerCode: "2040" };
			if (
				money.currency !== "KES" ||
				money.amount <= 0 ||
				!isWholeShillingAmount(money.amount) ||
				money.amount > DARAJA_MAX_TRANSACTION_MINOR_UNITS
			)
				return { kind: "refused", providerCode: "2" };
			if (!url || reference !== reference.trim() || reference.length > 100)
				return { kind: "not_sent", reason: "request_not_sent" };
			try {
				const ack = await client.b2cPayment(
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
				if (ack.OriginatorConversationID !== reference)
					return { kind: "outcome_unknown" };
				const providerReference = ack.ConversationID;
				return {
					kind: "started",
					providerReference,
					evidence: proof.seal({
						kind: "accepted",
						reference,
						providerReference,
						destination,
						money: { amount: money.amount, currency: money.currency },
					}),
				};
			} catch (error) {
				return error instanceof Object && input.unsent.has(error)
					? { kind: "not_sent", reason: "request_not_sent" }
					: { kind: "outcome_unknown" };
			}
		},
		async query(check): Promise<QueryResult> {
			let accepted: Extract<Evidence, { kind: "accepted" }> | undefined;
			let notification: Extract<Evidence, { kind: "result" }> | undefined;
			for (const value of new Set(check.evidence)) {
				const data = proof.open(value);
				if (
					!data ||
					data.reference !== check.reference ||
					(check.providerReference !== null &&
						data.providerReference !== check.providerReference)
				)
					return conflict;
				if (data.kind === "accepted") {
					if (accepted) return conflict;
					accepted = data;
				} else {
					if (notification) return conflict;
					notification = data;
				}
			}
			if (!accepted || !notification) return { status: "pending" };
			const { reference, providerReference, destination, money } = accepted;
			const phone = tryNormalizePhoneNumber(destination);
			if (
				!phone ||
				notification.providerReference !== providerReference ||
				(notification.money && notification.money.amount !== money.amount) ||
				(notification.recipient &&
					notification.recipient !== recipientKey(reference, phone))
			)
				return conflict;
			const common = {
				account,
				reference,
				providerReference,
				destination,
				money,
			};
			const { code, transactionId, occurredAt } = notification;
			if (code !== "0") {
				if (notification.money || occurredAt !== undefined) return conflict;
				const reason = darajaErrors.codes.payout.get(code);
				if (!reason || !finalFailures.has(reason)) return incomplete;
				return { ...common, status: "failed", providerCode: code };
			}
			if (
				!notification.money ||
				!transactionId ||
				!notification.recipient ||
				occurredAt === undefined
			)
				return incomplete;
			return {
				...common,
				status: "succeeded",
				transactionId,
				occurredAt: new Date(occurredAt),
			};
		},
	};
	return { payout: url ? payout : undefined, callback: result.callback };
}
