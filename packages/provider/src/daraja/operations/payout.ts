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
import { resultCallback } from "../callbacks/result";
import { parseB2CResult } from "../contracts";
import { paymentErrors } from "../errors/payment-codes";
import type { OperationContext } from "../http/connection";
import {
	MAX_TRANSACTION_MINOR_UNITS,
	isWholeShillingAmount,
} from "../protocol/money";
import { tryNormalizePhoneNumber } from "../protocol/phone";
import { formatTimestamp } from "../protocol/time";
import { payoutBalanceFacts } from "./balance";

const finalFailureCodes = new Set<string>([
	paymentErrors.payoutInsufficientBalance().code,
	paymentErrors.payoutAmountRejected().code,
	paymentErrors.payoutLimitExceeded().code,
	paymentErrors.payoutNotAccepted().code,
	paymentErrors.payoutInitiatorRejected().code,
	paymentErrors.payoutRecipientRejected().code,
	paymentErrors.payoutCredentialLocked().code,
]);

const acknowledgementSchema = outboundIdentitySchema.extend({
	type: z.literal("accepted"),
	destination: z.string().min(1),
	money: kesMoneySchema,
});
const notificationSchema = outboundIdentitySchema.extend({
	type: z.literal("result"),
	code: z.string(),
	recipient: z.string().nullable(),
	transactionId: z.string().optional(),
	money: kesMoneySchema.optional(),
	occurredAt: z.int().optional(),
});
const payoutEvidenceSchema = z.discriminatedUnion("type", [
	acknowledgementSchema,
	notificationSchema,
]);

export function createPayout(
	input: OperationContext<"b2cPayment"> & { url?: string },
) {
	const { client, url, account } = input;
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
				const completionTimestamp = TransactionCompletedDateTime.replace(
					/^(\d{2})\.(\d{2})\.(\d{4})\s+(\d{2}):(\d{2}):(\d{2})$/,
					"$3$2$1$4$5$6",
				);
				if (
					payment.completed_at === undefined ||
					formatTimestamp(payment.completed_at) !== completionTimestamp
				)
					return null;
			}
			const recipientPhone = payment.receiver_party_public_name?.split(
				/\s+-\s+/,
				1,
			)[0];
			const recipient =
				recipientPhone && tryNormalizePhoneNumber(recipientPhone);
			if (recipientPhone && !recipient) return null;
			const providerReference = payment.conversation_id;
			const evidence = callbackEvidence.seal({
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
				eventId: callbackEvidence.digest("event", evidence),
				facts: [
					{ type: "payout_hint", providerReference },
					...payoutBalanceFacts(account, payment),
				],
			};
		},
	);
	const payout: OutboundPort<PayoutInput> = {
		async send({ reference, destination, money }, signal) {
			const phone = tryNormalizePhoneNumber(destination);
			if (!phone) return { type: "refused", providerCode: "2040" };
			if (
				money.currency !== "KES" ||
				money.amount <= 0 ||
				!isWholeShillingAmount(money.amount) ||
				money.amount > MAX_TRANSACTION_MINOR_UNITS
			)
				return { type: "refused", providerCode: "2" };
			if (!url || reference !== reference.trim() || reference.length > 100)
				return { type: "not_sent", reason: "request_not_sent" };
			try {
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
			} catch (error) {
				return input.sendFailure(error);
			}
		},
		query: defineResultQuery<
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
			if (code !== "0") {
				if (notification.money || occurredAt !== undefined)
					return conflictingEvidence();
				const reason = paymentErrors.codes.payout.get(code);
				if (!reason || !finalFailureCodes.has(reason))
					return incompleteEvidence();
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
	};
	return { payout: url ? payout : undefined, callback: result.callback };
}
