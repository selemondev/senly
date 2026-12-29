import * as z from "zod";

import type { RefundPort } from "../../index";
import {
	conflictingEvidence,
	definePaymentLifecycle,
	incompleteEvidence,
} from "../../payments/lifecycle";
import {
	createEvidence,
	defineResultQuery,
	kesMoneySchema,
	outboundIdentitySchema,
} from "../callbacks/evidence";
import { matchesTransfer, resultCallback } from "../callbacks/result";
import { parseTransactionStatusResultBody } from "../contracts";
import type { Connection } from "../http/connection";
import {
	KES_MINOR_UNITS_PER_SHILLING,
	validTransaction,
} from "../protocol/money";
import { parseDateTime } from "../protocol/time";
import { query, send } from "./dispatch";

const reversalLifecycle = definePaymentLifecycle({
	succeeded: "0",
	failed: ["1", "2", "11", "21", "2001", "2006", "2028", "8006", "R000002"],
	unknown: "incomplete_evidence",
});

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

export function createReversal(input: Connection, url: string) {
	const { client, account } = input;
	const enabled = !!input.settings.refund;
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
			const {
				OriginalTransactionID,
				TransCompletedTime,
				ReceiptNo,
				TransactionReceipt,
			} = result.result_parameters;
			const code = String(parsed.Result.ResultCode);
			if (code !== "0" && (ReceiptNo || TransactionReceipt)) return null;
			const occurredAt = TransCompletedTime
				? (parseDateTime(TransCompletedTime) ?? undefined)
				: undefined;
			if (
				!matchesTransfer(result.result_parameters, {
					amount: result.amount,
					transactionId: result.transaction_id,
					completedAt: occurredAt,
				})
			)
				return null;
			const providerReference = result.originator_conversation_id;
			const evidence = callbackEvidence.seal({
				type: "result",
				reference,
				providerReference,
				conversation: result.conversation_id,
				code,
				originalTransactionId: OriginalTransactionID,
				transactionId: result.transaction_id,
				occurredAt,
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

	const verify = defineResultQuery<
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
		const decision = reversalLifecycle(result.code);
		if (decision.status !== "verify") return decision;
		if (decision.outcome === "failed") {
			if (result.occurredAt !== undefined || result.money)
				return conflictingEvidence();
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
		send: send(
			input,
			"refund",
			async (
				{ reference, originalTransactionId, money, destination },
				signal,
			) => {
				if (!validTransaction(money))
					return { type: "refused", providerCode: "2" };
				if (
					destination !== undefined ||
					!originalTransactionId ||
					originalTransactionId !== originalTransactionId.trim()
				)
					return { type: "refused", providerCode: "R000002" };
				const acknowledgement = await client.reversalRequest(
					{
						transaction_id: originalTransactionId,
						amount: money.amount,
						...reversal.urls(url, reference),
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
			},
		),
		query: query(input, "refund", verify),
	};
	return { refund: enabled ? refund : undefined, callback: reversal.callback };
}
