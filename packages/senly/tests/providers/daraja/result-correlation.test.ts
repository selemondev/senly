import { TransactionStatus } from "@senly/shared";
import { describe, expect, test, vi } from "vitest";

import { processDarajaCallback } from "@/core/providers/daraja/process";
import { issueTransactionStatusQuery } from "@/core/providers/daraja/status-query";
import type { PaymentContext } from "@/core/types/context";
import { NO_CANCEL } from "@/test-support/daraja";
import { partialFake } from "@/test-support/partial-fake";

const REFUND = {
	id: "re_1",
	provider_reference: "oc_reversal",
	provider_metadata: {
		originator_conversation_id: "oc_reversal",
		conversation_id: "AG_reversal",
	},
};

const TRANSACTION = {
	id: "txn_1",
	provider_reference: "RCPT000001",
	provider_metadata: {},
};

const resultBody = (input: {
	originator: string;
	conversation: string;
	receipt?: string;
	status?: string;
}) => ({
	Result: {
		ResultType: 0,
		ResultCode: 0,
		ResultDesc: "The service request is processed successfully.",
		OriginatorConversationID: input.originator,
		ConversationID: input.conversation,
		TransactionID: "OEI2AK4XXX",
		ResultParameters: {
			ResultParameter: [
				{ Key: "TransactionStatus", Value: input.status ?? "Completed" },
				...(input.receipt ? [{ Key: "ReceiptNo", Value: input.receipt }] : []),
			],
		},
	},
});

const setup = () => {
	const store = new Map<string, unknown>();
	const redis = {
		get: async <T>(key: string): Promise<T | null> => {
			// SAFETY: callers read back the exact type previously stored under key.
			return (store.get(key) ?? null) as T | null;
		},
		set: async <T>(key: string, value: T) => {
			store.set(key, value);
		},
	};
	const internalAdapter = {
		findPayoutByOriginatorConversationId: vi.fn(async () => null),
		findRefundByProviderReference: vi.fn(async (reference: string) =>
			reference === REFUND.provider_reference ? REFUND : null,
		),
		findTransactionByProviderReference: vi.fn(async (reference: string) =>
			reference === TRANSACTION.provider_reference ? TRANSACTION : null,
		),
		findProviderEventRecord: vi.fn(async () => null),
		updateTransactionStatusIfCurrent: vi.fn(async () => null),
		createProviderEventRecord: vi.fn(async () => ({ id: "per_1" })),
	};
	const add = vi.fn(async () => ({ id: "job_1" }));
	const context = partialFake<PaymentContext>({
		internalAdapter,
		internalQueues: { payment: { add } },
		options: { redis },
	});
	return { context, internalAdapter, add, redis };
};

describe("Daraja Result correlation", () => {
	test("a reversal Result with the refund's OriginatorConversationID but another ConversationID settles nothing", async () => {
		const { context, internalAdapter, add } = setup();

		const outcome = await processDarajaCallback(
			context,
			resultBody({ originator: "oc_reversal", conversation: "AG_forged" }),
		);

		expect(outcome).toMatchObject({
			kind: "transaction_status",
			matched: false,
			rejection: "unknown_originator_conversation",
		});
		expect(add).not.toHaveBeenCalled();
		expect(
			internalAdapter.updateTransactionStatusIfCurrent,
		).not.toHaveBeenCalled();
	});

	test("a reversal Result carrying both stored conversation ids queues the refund result", async () => {
		const { context, add } = setup();

		const outcome = await processDarajaCallback(
			context,
			resultBody({ originator: "oc_reversal", conversation: "AG_reversal" }),
		);

		expect(outcome).toMatchObject({
			kind: "reversal",
			matched: true,
			refund_id: "re_1",
		});
		expect(add).toHaveBeenCalledTimes(1);
	});

	test("a status Result naming a real receipt but an unissued OriginatorConversationID changes nothing", async () => {
		const { context, internalAdapter } = setup();

		const outcome = await processDarajaCallback(
			context,
			resultBody({
				originator: "oc_forged",
				conversation: "AG_forged",
				receipt: TRANSACTION.provider_reference,
			}),
		);

		expect(outcome).toMatchObject({
			kind: "transaction_status",
			matched: false,
			rejection: "unknown_originator_conversation",
		});
		expect(
			internalAdapter.findTransactionByProviderReference,
		).not.toHaveBeenCalled();
		expect(
			internalAdapter.updateTransactionStatusIfCurrent,
		).not.toHaveBeenCalled();
	});

	test("a status Result for a query Senly issued updates the transaction", async () => {
		const { context, internalAdapter, redis } = setup();
		await issueTransactionStatusQuery(
			{
				transactionStatusQuery: async () => ({
					OriginatorConversationID: "oc_query",
					ConversationID: "AG_query",
					ResponseCode: "0",
					ResponseDescription: "Accept the service request successfully.",
				}),
			},
			redis,
			{ transaction_id: TRANSACTION.provider_reference },
			NO_CANCEL,
		);

		const outcome = await processDarajaCallback(
			context,
			resultBody({
				originator: "oc_query",
				conversation: "AG_query",
				receipt: TRANSACTION.provider_reference,
			}),
		);

		expect(outcome).toMatchObject({
			kind: "transaction_status",
			matched: true,
			transaction_id: "txn_1",
		});
		expect(
			internalAdapter.updateTransactionStatusIfCurrent,
		).toHaveBeenCalledWith(
			"txn_1",
			[
				TransactionStatus.PENDING,
				TransactionStatus.COMPLETED,
				TransactionStatus.FAILED,
			],
			expect.objectContaining({ status: TransactionStatus.COMPLETED }),
		);
	});

	test("a status Result for a query about a reversal queues the refund result", async () => {
		const { context, internalAdapter, add, redis } = setup();
		await issueTransactionStatusQuery(
			{
				transactionStatusQuery: async () => ({
					OriginatorConversationID: "oc_query",
					ConversationID: "AG_query",
					ResponseCode: "0",
					ResponseDescription: "Accept the service request successfully.",
				}),
			},
			redis,
			{ original_conversation_id: REFUND.provider_reference },
			NO_CANCEL,
		);

		const outcome = await processDarajaCallback(
			context,
			resultBody({
				originator: "oc_query",
				conversation: "AG_query",
				receipt: "RVS_1",
			}),
		);

		expect(outcome).toMatchObject({
			kind: "transaction_status",
			matched: true,
			refund_id: REFUND.id,
		});
		expect(add).toHaveBeenCalledTimes(1);
		expect(
			internalAdapter.updateTransactionStatusIfCurrent,
		).not.toHaveBeenCalled();
	});
});
