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
		// SAFETY: callers read back the same type T they wrote under key.
		get: async <T>(key: string) => (store.get(key) ?? null) as T | null,
		set: async <T>(key: string, value: T) => {
			store.set(key, value);
		},
	};
};

const confirmation = {
	TransactionType: "Pay Bill",
	TransID: "QKTRANS001",
	TransTime: "20261105120000",
	TransAmount: "50",
	BusinessShortCode: "600000",
	BillRefNumber: "INV-0001",
	InvoiceNumber: "",
	OrgAccountBalance: "",
	ThirdPartyTransID: "",
	MSISDN: "",
	FirstName: "",
	MiddleName: "",
	LastName: "",
};

const statusResult = (originator: string, resultCode: number | string) => ({
	Result: {
		ConversationID: `AG_${originator}`,
		OriginatorConversationID: originator,
		ResultCode: resultCode,
		ResultDesc: "Internal Failure",
		ResultType: 0,
		TransactionID: "",
	},
});

describe("C2B Transaction Status Results with a temporary or initiator ResultCode", () => {
	test.each([17, 26, 100000001, 100000002, "SFC_IC0003"])(
		"a Result with ResultCode %s does not stop the status queries for a paybill confirmation",
		async (resultCode) => {
			const redis = memoryRedis();
			const queried: string[] = [];
			const job: C2BTransactionStatusVerificationJobData = {
				transaction_id: confirmation.TransID,
				confirmation,
				attempt: 0,
			};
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
				reschedule: async () => undefined,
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
				statusResult("oc_0", resultCode),
			);
			const next = await verifyC2BWithTransactionStatus(
				{ ...job, attempt: 1 },
				deps,
			);

			expect({ next, queried }).toEqual({
				next: "rescheduled",
				queried: ["oc_0", "oc_1"],
			});
		},
	);
});
