import type * as z from "zod";

import type { CallbackEvent, CallbackRequest } from "../../index";
import {
	type ParsedTransactionStatusResult,
	parseAmountMinorUnits,
	transactionStatusResultSchema,
} from "../contracts";
import { readDarajaBody } from "../protocol/json";
import { validTransaction } from "../protocol/money";
import { formatTimestamp, parseDottedDateTime } from "../protocol/time";
import type { createEvidence } from "./evidence";

export type Result = z.output<typeof transactionStatusResultSchema>;
type Notice = Omit<CallbackEvent, "response" | "reference">;

export function validResult({ Result: result }: Result) {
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

export function resultCallback(
	enabled: boolean,
	callbackEvidence: Pick<
		ReturnType<typeof createEvidence>,
		"token" | "reference" | "digest"
	>,
	parse: (result: Result, reference: string) => Notice | "failed" | null,
) {
	function receive(request: CallbackRequest): CallbackEvent | null {
		if (!enabled) return null;
		const signed = callbackEvidence.reference(request);
		if (!signed) return null;
		const reference = signed.slice(1);
		const response = Response.json({ ResultCode: 0, ResultDesc: "Accepted" });
		const ignored = (
			reason: "timeout" | "interim" | "failed",
		): CallbackEvent => ({
			response,
			eventId: reason + ":" + callbackEvidence.digest("notice", reference),
			facts: [],
		});
		if (signed.startsWith("t")) return ignored("timeout");
		if (!signed.startsWith("r")) return null;
		const parsed = readDarajaBody(
			request.body,
			transactionStatusResultSchema.parse,
		);
		if (!validResult(parsed)) return null;
		if (parsed.Result.ResultType !== 0) return ignored("interim");
		const notification = parse(parsed, reference);
		if (notification === "failed") return ignored("failed");
		return notification && { response, reference, ...notification };
	}

	return {
		urls(url: string, reference: string) {
			const now = new Date();
			const buildCallbackUrl = (type: "r" | "t") => {
				const target = new URL(url);
				target.searchParams.set(
					"t",
					callbackEvidence.token(type + reference, now),
				);
				return target.href;
			};
			return {
				result_url: buildCallbackUrl("r"),
				timeout_url: buildCallbackUrl("t"),
			};
		},
		callback: {
			verify(request: CallbackRequest) {
				try {
					return receive(request) !== null;
				} catch {
					return false;
				}
			},
			handle(request: CallbackRequest) {
				const event = receive(request);
				if (!event) throw new Error("Invalid Daraja result callback.");
				return event;
			},
		},
	};
}
