import * as z from "zod";

import type { OutboundPort, PayoutInput } from "../../index";
import {
	conflict,
	createEvidence,
	defineResultQuery,
	incomplete,
	kes,
	outboundIdentity,
} from "../callbacks/evidence";
import { resultCallback } from "../callbacks/result";
import { parseB2CResult } from "../contracts";
import { darajaErrors } from "../errors";
import type { DarajaOperation } from "../http/connection";
import {
	DARAJA_MAX_TRANSACTION_MINOR_UNITS,
	formatDarajaTimestamp,
	isWholeShillingAmount,
	tryNormalizePhoneNumber,
} from "../protocol";
import { payoutBalanceFacts } from "./balance";

const finalFailures = new Set<string>([
	darajaErrors.payoutInsufficientBalance().code,
	darajaErrors.payoutAmountRejected().code,
	darajaErrors.payoutLimitExceeded().code,
	darajaErrors.payoutNotAccepted().code,
	darajaErrors.payoutInitiatorRejected().code,
	darajaErrors.payoutRecipientRejected().code,
	darajaErrors.payoutCredentialLocked().code,
]);

const acknowledgement = outboundIdentity.extend({
	type: z.literal("accepted"),
	destination: z.string().min(1),
	money: kes,
});
const notificationRecord = outboundIdentity.extend({
	type: z.literal("result"),
	code: z.string(),
	recipient: z.string().nullable(),
	transactionId: z.string().optional(),
	money: kes.optional(),
	occurredAt: z.int().optional(),
});
const record = z.discriminatedUnion("type", [
	acknowledgement,
	notificationRecord,
]);

export function createPayout(
	input: DarajaOperation<"b2cPayment"> & { url?: string },
) {
	const { client, url, account } = input;
	const proof = createEvidence(input, "daraja-payout-v1", record);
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
			type: "result",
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
				{ type: "payout_hint", providerReference },
				...payoutBalanceFacts(account, payment),
			],
		};
	});
	const payout: OutboundPort<PayoutInput> = {
		async send({ reference, destination, money }, signal) {
			const phone = tryNormalizePhoneNumber(destination);
			if (!phone) return { type: "refused", providerCode: "2040" };
			if (
				money.currency !== "KES" ||
				money.amount <= 0 ||
				!isWholeShillingAmount(money.amount) ||
				money.amount > DARAJA_MAX_TRANSACTION_MINOR_UNITS
			)
				return { type: "refused", providerCode: "2" };
			if (!url || reference !== reference.trim() || reference.length > 100)
				return { type: "not_sent", reason: "request_not_sent" };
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
					return { type: "outcome_unknown" };
				const providerReference = ack.ConversationID;
				return {
					type: "started",
					providerReference,
					evidence: proof.seal({
						type: "accepted",
						reference,
						providerReference,
						destination,
						money: { amount: money.amount, currency: money.currency },
					}),
				};
			} catch (error) {
				return input.sendFailure(error);
			}
		},
		query: defineResultQuery<
			z.output<typeof acknowledgement>,
			z.output<typeof notificationRecord>
		>(proof.open, (accepted, notification) => {
			const { reference, providerReference, destination, money } = accepted;
			const phone = tryNormalizePhoneNumber(destination);
			if (
				!phone ||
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
		}),
	};
	return { payout: url ? payout : undefined, callback: result.callback };
}
