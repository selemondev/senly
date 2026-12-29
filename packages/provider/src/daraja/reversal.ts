import * as z from "zod";

import type { RefundPort, QueryInput, QueryResult } from "../index";
import type { createDarajaClient } from "./client";
import { parseTransactionStatusResultBody } from "./contracts";
import { darajaErrors } from "./errors";
import { createEvidence } from "./evidence";
import {
	DARAJA_MAX_TRANSACTION_MINOR_UNITS,
	KES_MINOR_UNITS_PER_SHILLING,
	formatDarajaTimestamp,
	isWholeShillingAmount,
	parseDarajaDateTime,
} from "./protocol";
import { resultCallback } from "./result";

const identity = z.object({
	reference: z.string().min(1),
	providerReference: z.string().min(1),
	conversation: z.string().min(1),
});
const kes = z.object({
	currency: z.literal("KES"),
	amount: z.int().positive(),
});
const record = z.discriminatedUnion("type", [
	identity.extend({
		type: z.literal("accepted"),
		originalTransactionId: z.string().min(1),
		money: kes,
	}),
	identity.extend({
		type: z.literal("result"),
		code: z.string(),
		originalTransactionId: z.string().optional(),
		money: kes.optional(),
		transactionId: z.string().optional(),
		occurredAt: z.int().optional(),
	}),
]);
type Evidence = z.infer<typeof record>;

const conflict = { status: "review", reason: "conflicting_evidence" } as const;
const incomplete = { status: "review", reason: "incomplete_evidence" } as const;

export function createReversal(input: {
	client: Pick<ReturnType<typeof createDarajaClient>, "reversalRequest">;
	account: string;
	url: string;
	secret: string;
	scope: string;
	sourceIps: readonly string[];
	unsent: WeakSet<object>;
	enabled: boolean;
}) {
	const { client, account, enabled } = input;
	const proof = createEvidence(
		input.secret,
		input.scope,
		input.sourceIps,
		"daraja-reversal-v1",
		record,
	);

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

	async function query(check: QueryInput): Promise<QueryResult> {
		let accepted: Extract<Evidence, { type: "accepted" }> | undefined;
		let result: Extract<Evidence, { type: "result" }> | undefined;
		for (const value of new Set(check.evidence)) {
			const data = proof.open(value);
			if (
				!data ||
				data.reference !== check.reference ||
				(check.providerReference !== null &&
					data.providerReference !== check.providerReference)
			)
				return conflict;
			if (data.type === "accepted") {
				if (accepted) return conflict;
				accepted = data;
			} else {
				if (result) return conflict;
				result = data;
			}
		}
		if (!accepted || !result) return { status: "pending" };
		const {
			providerReference,
			reference,
			money,
			originalTransactionId,
			conversation,
		} = accepted;
		if (
			result.providerReference !== providerReference ||
			result.conversation !== conversation ||
			(result.money && result.money.amount !== money.amount) ||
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
	}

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
				return error instanceof Object && input.unsent.has(error)
					? { type: "not_sent", reason: "request_not_sent" }
					: { type: "outcome_unknown" };
			}
		},
		query,
	};
	return {
		refund: enabled ? refund : undefined,
		callback: reversal.callback,
	};
}
