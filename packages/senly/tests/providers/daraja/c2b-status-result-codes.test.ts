import { describe, expect, test } from "vitest";

import { verifyC2BWithTransactionStatus } from "@/core/payments/c2b-status-verification";
import { processTransactionStatusResult } from "@/core/providers/daraja/process";
import {
	isC2BContradicted,
	issueTransactionStatusQuery,
	isTransactionStatusQueryUnavailable,
} from "@/core/providers/daraja/status-query";
import type { PaymentContext } from "@/core/types/context";
import type { C2BTransactionStatusVerificationJobData } from "@/core/types/queues.interface";
import { NO_CANCEL } from "@/test-support/daraja";
import { partialFake } from "@/test-support/partial-fake";

const memoryRedis = () => {
	const store = new Map<string, unknown>();
	return {
		get: async <T>(key: string) => {
			// SAFETY: callers read back values stored under the same key with set<T>.
			return (store.get(key) ?? null) as T | null;
		},
		set: async <T>(key: string, value: T) => {
			store.set(key, value);
		},
	};
};

const confirmation = {
	TransactionType: "Pay Bill",
	TransID: "QKTRANS002",
	TransTime: "20261105120000",
	TransAmount: "50",
	BusinessShortCode: "600000",
	BillRefNumber: "INV-0002",
	InvoiceNumber: "",
	OrgAccountBalance: "",
	ThirdPartyTransID: "",
	MSISDN: "254712345678",
	FirstName: "",
	MiddleName: "",
	LastName: "",
};

const failedResult = (
	originator: string,
	resultCode: number | string,
	resultDesc: string,
) => ({
	Result: {
		ConversationID: `AG_${originator}`,
		OriginatorConversationID: originator,
		ResultCode: resultCode,
		ResultDesc: resultDesc,
		ResultType: 0,
		TransactionID: "",
	},
});

const run = async (resultCode: number | string, resultDesc: string) => {
	const redis = memoryRedis();
	const queried: string[] = [];
	const rescheduled: Array<{ attempt: number; delayMs: number }> = [];
	// SAFETY: the verification reads only transaction_id, confirmation and attempt.
	const job = {
		transaction_id: confirmation.TransID,
		confirmation,
		attempt: 0,
	} as C2BTransactionStatusVerificationJobData;
	const deps = {
		isSettled: async () => false,
		isConflicting: async () => false,
		isContradicted: (transactionId: string) =>
			isC2BContradicted(redis, transactionId),
		query: (data: C2BTransactionStatusVerificationJobData) =>
			issueTransactionStatusQuery(
				{
					transactionStatusQuery: async () => {
						queried.push(`oc_${queried.length}`);
						return {
							OriginatorConversationID: queried.at(-1)!,
							ConversationID: "AG_ack",
							ResponseCode: "0",
							ResponseDescription: "Accepted",
						};
					},
				},
				redis,
				{ transaction_id: data.transaction_id },
				{ ...NO_CANCEL, c2bConfirmation: data.confirmation },
			),
		reschedule: async (
			data: C2BTransactionStatusVerificationJobData,
			delayMs: number,
		) => {
			rescheduled.push({ attempt: data.attempt, delayMs });
		},
		isUnavailable: isTransactionStatusQueryUnavailable,
		storeUnverified: async () => undefined,
		review: async () => null,
	};
	const context = partialFake<PaymentContext>({
		options: { redis },
		secret: "s".repeat(32),
	});

	await verifyC2BWithTransactionStatus(job, deps);
	await processTransactionStatusResult(
		context,
		failedResult("oc_0", resultCode, resultDesc),
	);
	const next = await verifyC2BWithTransactionStatus(
		{ ...job, attempt: 1 },
		deps,
	);
	return { next, queried, rescheduled };
};

describe("a failed Transaction Status Result for a paybill confirmation", () => {
	test.each([
		[2001, "The initiator information is invalid."],
		[2028, "The request is not permitted according to product assignment."],
		[8006, "The security credential is locked."],
		[21, "The initiator is not allowed to initiate this request."],
		[100000011, "System is busy. Please try again later."],
	])(
		"ResultCode %s keeps the status queries on their schedule",
		async (resultCode, resultDesc) => {
			expect(await run(resultCode, resultDesc)).toEqual({
				next: "rescheduled",
				queried: ["oc_0", "oc_1"],
				rescheduled: [
					{ attempt: 1, delayMs: 30_000 },
					{ attempt: 2, delayMs: 120_000 },
				],
			});
		},
	);

	test.each([
		[1, "The balance is insufficient for the transaction."],
		[500, "Transaction not found."],
		["SFC_IC0001", "The transaction does not exist."],
		["R000001", "The transaction is not available for reversal."],
	])(
		"ResultCode %s skips the remaining queries and waits for the 22.5-minute store",
		async (resultCode, resultDesc) => {
			expect(await run(resultCode, resultDesc)).toEqual({
				next: "rescheduled",
				queried: ["oc_0"],
				rescheduled: [
					{ attempt: 1, delayMs: 30_000 },
					{ attempt: 4, delayMs: 1_320_000 },
				],
			});
		},
	);
});
