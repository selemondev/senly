import * as z from "zod";

import type { RefundPort } from "../../index";
import {
	conflict,
	createEvidence,
	defineResultQuery,
	incomplete,
	kes,
	outboundIdentity,
} from "../callbacks/evidence";
import { resultCallback } from "../callbacks/result";
import { parseTransactionStatusResultBody } from "../contracts";
import { darajaErrors } from "../errors";
import type { DarajaOperation } from "../http/connection";
import {
	DARAJA_MAX_TRANSACTION_MINOR_UNITS,
	formatDarajaTimestamp,
	isWholeShillingAmount,
	KES_MINOR_UNITS_PER_SHILLING,
	parseDarajaDateTime,
} from "../protocol";

const identity = outboundIdentity.extend({ conversation: z.string().min(1) });
const acknowledgement = identity.extend({
	type: z.literal("accepted"),
	originalTransactionId: z.string().min(1),
	money: kes,
});
const notificationRecord = identity.extend({
	type: z.literal("result"),
	code: z.string(),
	originalTransactionId: z.string().optional(),
	money: kes.optional(),
	transactionId: z.string().optional(),
	occurredAt: z.int().optional(),
});
const record = z.discriminatedUnion("type", [
	acknowledgement,
	notificationRecord,
]);

export function createReversal(
	input: DarajaOperation<"reversalRequest"> & { url: string; enabled: boolean },
) {
	const { client, account, enabled } = input;
	const proof = createEvidence(input, "daraja-reversal-v1", record);

	const reversal = resultCallback(enabled, proof, (parsed, reference) => {
		const result = parseTransactionStatusResultBody(parsed);
		const { OriginalTransactionID, TransCompletedTime, Amount, Currency } =
			result.result_parameters;
		if (
			(Amount !== undefined && !result.amount) ||
			(Currency !== undefined && Currency !== "KES")
		)
			return null;
		const occurredAt = TransCompletedTime
			? parseDarajaDateTime(TransCompletedTime)
			: null;
		if (
			TransCompletedTime &&
			(occurredAt === null ||
				formatDarajaTimestamp(occurredAt) !== TransCompletedTime)
		)
			return null;
		const providerReference = result.originator_conversation_id;
		const evidence = proof.seal({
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
			eventId: proof.digest("event", evidence),
			facts: [{ type: "refund_hint", providerReference }],
		};
	});

	const query = defineResultQuery<
		z.output<typeof acknowledgement>,
		z.output<typeof notificationRecord>
	>(proof.open, (accepted, result) => {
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
			return conflict;
		const common = {
			reference,
			providerReference,
			account,
			originalTransactionId,
			money,
		};
		if (result.code !== "0") {
			if (result.occurredAt !== undefined || result.money) return conflict;
			if (
				result.code === "R000001" ||
				!darajaErrors.codes.refund.has(result.code)
			)
				return incomplete;
			return { ...common, status: "failed", providerCode: result.code };
		}
		if (
			!result.transactionId ||
			!result.money ||
			!result.originalTransactionId ||
			result.occurredAt === undefined
		)
			return incomplete;
		if (result.transactionId === originalTransactionId) return conflict;
		return {
			...common,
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
				money.amount > DARAJA_MAX_TRANSACTION_MINOR_UNITS
			)
				return { type: "refused", providerCode: "2" };
			if (
				destination !== undefined ||
				originalTransactionId !== originalTransactionId.trim()
			)
				return { type: "refused", providerCode: "R000002" };
			try {
				const ack = await client.reversalRequest(
					{
						transaction_id: originalTransactionId,
						amount: money.amount,
						...reversal.urls(input.url, reference),
					},
					{ signal },
				);
				if (ack.ResponseCode !== "0") return { type: "outcome_unknown" };
				const providerReference = ack.OriginatorConversationID;
				return {
					type: "started",
					providerReference,
					evidence: proof.seal({
						type: "accepted",
						reference,
						providerReference,
						conversation: ack.ConversationID,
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
