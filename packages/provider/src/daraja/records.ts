import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";

import * as z from "zod";

import type { CallbackRequest, QueryInput, QueryResult } from "../index";
import {
	conflictingEvidence,
	definePaymentLifecycle,
} from "../payments/lifecycle";
import {
	signCallbackToken,
	verifyCallbackToken,
	isAllowedCallbackIp,
} from "./api/callbacks";
import {
	b2cFromStatus,
	type ParsedTransactionStatusResult,
	parseAmountMinorUnits,
	type transactionStatusResultSchema,
	parseTransactionStatusResultBody,
} from "./api/contracts";
import {
	formatTimestamp,
	parseDateTime,
	parseDottedDateTime,
	tryNormalizePhoneNumber,
	validTransaction,
} from "./api/values";

export function createEvidence<T extends { type: string }>(
	{
		secret,
		scope,
		sourceIps,
	}: { secret: string; scope: string; sourceIps: readonly string[] },
	namespace:
		| "daraja-stk-v1"
		| "daraja-reversal-v1"
		| "daraja-payout-v1"
		| "daraja-balance-v1",
	schema: z.ZodType<T>,
) {
	const digest = (purpose: string, value: string) =>
		createHmac("sha256", secret)
			.update(JSON.stringify([namespace, scope, purpose, value]))
			.digest("base64url");
	const tokenKey = digest("token", "");

	function seal({ type, ...fields }: T) {
		const value = JSON.stringify({ kind: type, ...fields });
		return digest("evidence", value) + "." + value;
	}

	function open(value: string) {
		const index = value.indexOf(".");
		if (index !== 43) return null;
		const payload = value.slice(index + 1);
		const signature = Buffer.from(value.slice(0, index));
		const expected = Buffer.from(digest("evidence", payload));
		if (
			signature.length !== expected.length ||
			!timingSafeEqual(signature, expected)
		)
			return null;
		const { kind, ...fields } = JSON.parse(payload);
		return schema.safeParse({ ...fields, type: kind }).data;
	}

	function reference(request: CallbackRequest) {
		if (!request.sourceIp || !isAllowedCallbackIp(request.sourceIp, sourceIps))
			return null;
		const tokens = request.query.getAll("t");
		if (tokens.length !== 1) return null;
		const encoded = verifyCallbackToken(
			tokens[0],
			tokenKey,
			request.receivedAt,
		);
		return encoded && Buffer.from(encoded, "base64url").toString("utf8");
	}

	return {
		digest,
		seal,
		open,
		reference,
		token(reference: string, now: Date) {
			return signCallbackToken(
				Buffer.from(reference).toString("base64url"),
				tokenKey,
				now,
			);
		},
	};
}

export const kesMoneySchema = z.object({
	amount: z.int().positive(),
	currency: z.literal("KES"),
});
export const outboundIdentitySchema = z.object({
	reference: z.string().min(1),
	providerReference: z.string().min(1),
});
type Identity = z.output<typeof outboundIdentitySchema>;
type Accepted = Identity & {
	type: "accepted";
	money: z.output<typeof kesMoneySchema>;
};
type OutboundResult = Identity & {
	type: "result";
	money?: z.output<typeof kesMoneySchema>;
};

export function defineResultQuery<
	Acknowledgement extends Accepted,
	Notification extends OutboundResult,
>(
	open: (value: string) => Acknowledgement | Notification | null | undefined,
	resolve: (accepted: Acknowledgement, result: Notification) => QueryResult,
) {
	return async (check: QueryInput): Promise<QueryResult> => {
		let accepted: Acknowledgement | undefined;
		let result: Notification | undefined;
		for (const value of new Set(check.evidence)) {
			const evidenceRecord = open(value);
			if (
				!evidenceRecord ||
				evidenceRecord.reference !== check.reference ||
				(check.providerReference !== null &&
					evidenceRecord.providerReference !== check.providerReference)
			)
				return conflictingEvidence();
			if (evidenceRecord.type === "accepted") {
				if (accepted) return conflictingEvidence();
				accepted = evidenceRecord;
			} else {
				if (result) return conflictingEvidence();
				result = evidenceRecord;
			}
		}
		if (!accepted || !result) return { status: "pending" };
		if (
			result.providerReference !== accepted.providerReference ||
			(result.money && result.money.amount !== accepted.money.amount)
		)
			return conflictingEvidence();
		return resolve(accepted, result);
	};
}

export type ResultNotification = z.output<typeof transactionStatusResultSchema>;

export function validResult({ Result: result }: ResultNotification) {
	if (
		!result.ConversationID ||
		!result.OriginatorConversationID ||
		!String(result.ResultCode)
	)
		return false;
	const parameters = result.ResultParameters?.ResultParameter;
	if (!Array.isArray(parameters)) return true;
	return new Set(parameters.map(({ Key }) => Key)).size === parameters.length;
}

export function matchesTransfer(
	fields: ParsedTransactionStatusResult["result_parameters"],
	transfer: {
		amount?: number;
		transactionId?: string;
		completedAt?: number;
	},
) {
	const { amount, transactionId, completedAt } = transfer;
	if ("Currency" in fields && fields.Currency !== "KES") return false;
	if (amount !== undefined && !validTransaction({ amount, currency: "KES" }))
		return false;
	for (const key of ["Amount", "TransactionAmount"]) {
		if (
			key in fields &&
			(amount === undefined || parseAmountMinorUnits(fields[key]) !== amount)
		)
			return false;
	}
	for (const key of ["ReceiptNo", "TransactionReceipt"]) {
		if (key in fields && (!transactionId || fields[key] !== transactionId))
			return false;
	}
	for (const key of ["FinalisedTime", "TransCompletedTime"]) {
		if (
			key in fields &&
			(completedAt === undefined ||
				fields[key] !== formatTimestamp(completedAt))
		)
			return false;
	}
	if (
		"TransactionCompletedDateTime" in fields &&
		(completedAt === undefined ||
			parseDottedDateTime(fields.TransactionCompletedDateTime ?? "") !==
				completedAt)
	)
		return false;
	return true;
}

export const payoutLifecycle = definePaymentLifecycle({
	succeeded: "0",
	failed: [
		"1",
		"2",
		"3",
		"4",
		"8",
		"11",
		"21",
		"2001",
		"2006",
		"2028",
		"2040",
		"8006",
		"SFC_IC0003",
	],
	unknown: "incomplete_evidence",
});

const statusLifecycle = definePaymentLifecycle({
	succeeded: "completed",
	failed: ["declined", "cancelled", "canceled", "expired"],
	unknown: "pending",
});

function recipientPhone(name: string | undefined) {
	const phone = name?.split(/\s+-\s+/, 1)[0];
	return phone ? tryNormalizePhoneNumber(phone) : undefined;
}

export function payoutResult(body: ResultNotification) {
	const status = parseTransactionStatusResultBody(body);
	const payment = b2cFromStatus(status);
	const parameters = status.result_parameters;
	const code = String(body.Result.ResultCode);
	const query = status.transaction_status?.toLowerCase();
	const isQuery = query !== undefined;
	const decision = isQuery
		? statusLifecycle(code === "0" ? query : "")
		: payoutLifecycle(code);
	const transactionId = isQuery
		? status.receipt_no
		: payment.transaction_receipt;
	const amount = isQuery ? status.amount : payment.amount;
	const recipient = recipientPhone(
		isQuery ? parameters.CreditPartyName : parameters.ReceiverPartyPublicName,
	);
	const completedAt = isQuery
		? (parseDateTime(parameters.FinalisedTime ?? "") ?? undefined)
		: payment.completed_at;
	const valid =
		validResult(body) &&
		status.result_type === 0 &&
		(isQuery ||
			!payment.transaction_id ||
			payment.transaction_id === transactionId) &&
		["ReceiverPartyPublicName", "CreditPartyName"].every(
			(key) =>
				!(key in parameters) ||
				(!!recipient && recipientPhone(parameters[key]) === recipient),
		) &&
		matchesTransfer(parameters, {
			amount,
			transactionId,
			completedAt,
		});

	return {
		valid,
		conflictingReceipt:
			decision.status === "verify" &&
			decision.outcome === "failed" &&
			!!(parameters.ReceiptNo || parameters.TransactionReceipt),
		code,
		decision,
		isQuery,
		payment,
		transactionId,
		amount,
		recipient,
		completedAt,
		transactionStatus: status.transaction_status,
	};
}
