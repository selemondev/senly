import * as z from "zod";

import type { RefundPort } from "../../index";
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
import { parseTransactionStatusResultBody } from "../contracts";
import { paymentErrors } from "../errors/payment-codes";
import type { OperationContext } from "../http/connection";
import {
	MAX_TRANSACTION_MINOR_UNITS,
	isWholeShillingAmount,
	KES_MINOR_UNITS_PER_SHILLING,
} from "../protocol/money";
import { formatTimestamp, parseDateTime } from "../protocol/time";

const reversalIdentitySchema = outboundIdentitySchema.extend({
	conversation: z.string().min(1),
});
const acknowledgementSchema = reversalIdentitySchema.extend({
	type: z.literal("accepted"),
	originalTransactionId: z.string().min(1),
	money: kesMoneySchema,
});
const notificationSchema = reversalIdentitySchema.extend({
	type: z.literal("result"),
	code: z.string(),
	originalTransactionId: z.string().optional(),
	money: kesMoneySchema.optional(),
	transactionId: z.string().optional(),
	occurredAt: z.int().optional(),
});
const reversalEvidenceSchema = z.discriminatedUnion("type", [
	acknowledgementSchema,
	notificationSchema,
]);

export function createReversal(
	input: OperationContext<"reversalRequest"> & {
		url: string;
		enabled: boolean;
	},
) {
	const { client, account, enabled } = input;
	const callbackEvidence = createEvidence(
		input,
		"daraja-reversal-v1",
		reversalEvidenceSchema,
	);

	const reversal = resultCallback(
		enabled,
		callbackEvidence,
		(parsed, reference) => {
			const result = parseTransactionStatusResultBody(parsed);
			const { OriginalTransactionID, TransCompletedTime, Amount, Currency } =
				result.result_parameters;
			if (
				(Amount !== undefined && !result.amount) ||
				(Currency !== undefined && Currency !== "KES")
			)
				return null;
			const occurredAt = TransCompletedTime
				? parseDateTime(TransCompletedTime)
				: null;
			if (
				TransCompletedTime &&
				(occurredAt === null ||
					formatTimestamp(occurredAt) !== TransCompletedTime)
			)
				return null;
			const providerReference = result.originator_conversation_id;
			const evidence = callbackEvidence.seal({
				type: "result",
				reference,
				providerReference,
				conversation: result.conversation_id,
				code: String(parsed.Result.ResultCode),
				originalTransactionId: OriginalTransactionID,
				transactionId: result.transaction_id,
				occurredAt: occurredAt ?? undefined,
				money: result.amount
					? { amount: result.amount, currency: "KES" }
					: undefined,
			});
			return {
				evidence,
				eventId: callbackEvidence.digest("event", evidence),
				facts: [{ type: "refund_hint", providerReference }],
			};
		},
	);

	const query = defineResultQuery<
		z.output<typeof acknowledgementSchema>,
		z.output<typeof notificationSchema>
	>(callbackEvidence.open, (accepted, result) => {
		const {
			providerReference,
			reference,
			money,
			originalTransactionId,
			conversation,
		} = accepted;
		if (
			result.conversation !== conversation ||
			(result.originalTransactionId &&
				result.originalTransactionId !== originalTransactionId)
		)
			return conflictingEvidence();
		const reversalDetails = {
			reference,
			providerReference,
			account,
			originalTransactionId,
			money,
		};
		if (result.code !== "0") {
			if (result.occurredAt !== undefined || result.money)
				return conflictingEvidence();
			if (
				result.code === "R000001" ||
				!paymentErrors.codes.refund.has(result.code)
			)
				return incompleteEvidence();
			return {
				...reversalDetails,
				status: "failed",
				providerCode: result.code,
			};
		}
		if (
			!result.transactionId ||
			!result.money ||
			!result.originalTransactionId ||
			result.occurredAt === undefined
		)
			return incompleteEvidence();
		if (result.transactionId === originalTransactionId)
			return conflictingEvidence();
		return {
			...reversalDetails,
			status: "succeeded",
			transactionId: result.transactionId,
			occurredAt: new Date(result.occurredAt),
		};
	});

	const refund: RefundPort = {
		amountStep: { KES: KES_MINOR_UNITS_PER_SHILLING },
		async send(
			{ reference, originalTransactionId, money, destination },
			signal,
		) {
			if (
				money.currency !== "KES" ||
				!isWholeShillingAmount(money.amount) ||
				money.amount > MAX_TRANSACTION_MINOR_UNITS
			)
				return { type: "refused", providerCode: "2" };
			if (
				destination !== undefined ||
				originalTransactionId !== originalTransactionId.trim()
			)
				return { type: "refused", providerCode: "R000002" };
			try {
				const acknowledgement = await client.reversalRequest(
					{
						transaction_id: originalTransactionId,
						amount: money.amount,
						...reversal.urls(input.url, reference),
					},
					{ signal },
				);
				if (acknowledgement.ResponseCode !== "0")
					return { type: "outcome_unknown" };
				const providerReference = acknowledgement.OriginatorConversationID;
				return {
					type: "started",
					providerReference,
					evidence: callbackEvidence.seal({
						type: "accepted",
						reference,
						providerReference,
						conversation: acknowledgement.ConversationID,
						originalTransactionId,
						money: { amount: money.amount, currency: money.currency },
					}),
				};
			} catch (error) {
				return input.sendFailure(error);
			}
		},
		query,
	};
	return {
		refund: enabled ? refund : undefined,
		callback: reversal.callback,
	};
}
