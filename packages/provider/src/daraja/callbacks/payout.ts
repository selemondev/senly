import { definePaymentLifecycle } from "../../payments/lifecycle";
import { b2cFromStatus, parseTransactionStatusResultBody } from "../contracts";
import { tryNormalizePhoneNumber } from "../protocol/phone";
import { parseDateTime } from "../protocol/time";
import { matchesTransfer, type Result, validResult } from "./result";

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

export function payoutResult(body: Result) {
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
