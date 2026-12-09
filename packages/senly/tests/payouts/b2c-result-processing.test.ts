import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
	type IssuedRequest,
	issuedRequestKey,
} from "@/core/providers/daraja/issued-requests";
import { findLastAccountBalance } from "@/core/providers/daraja/last-account-balance";
import { processDarajaCallback } from "@/core/providers/daraja/process";
import { issuedTransactionStatusQueryKey } from "@/core/providers/daraja/status-query";
import type { PayoutResultJobData } from "@/core/types/queues.interface";

const NOW = new Date("2030-01-01T12:00:00.000Z");
const PAYOUT = { id: "po_1" };
const ORIGINATOR = "oc-payout-1";
const CONVERSATION = "AG_payout_1";

type Parameter = { Key: string; Value: string };

const b2cResult = (
	overrides: {
		ResultType?: number;
		ResultCode?: number | string;
		ConversationID?: string;
		OriginatorConversationID?: string;
		parameters?: Parameter[];
	} = {},
) => ({
	Result: {
		ResultType: overrides.ResultType ?? 0,
		ResultCode: overrides.ResultCode ?? 0,
		ResultDesc: "The service request is processed successfully.",
		OriginatorConversationID: overrides.OriginatorConversationID ?? ORIGINATOR,
		ConversationID: overrides.ConversationID ?? CONVERSATION,
		TransactionID: "SLK1ABCDEF",
		ResultParameters: {
			ResultParameter: overrides.parameters ?? [
				{ Key: "TransactionAmount", Value: "2500.00" },
				{ Key: "TransactionReceipt", Value: "SLK1ABCDEF" },
				{
					Key: "ReceiverPartyPublicName",
					Value: "254712345678 - JOHN DOE",
				},
				{ Key: "B2CUtilityAccountAvailableFunds", Value: "15000.50" },
				{ Key: "B2CWorkingAccountAvailableFunds", Value: "300.00" },
				{ Key: "B2CChargesPaidAccountAvailableFunds", Value: "0.00" },
			],
		},
	},
});

const statusResult = (input: {
	status: string;
	resultCode?: number;
	amount?: string;
	receipt?: string;
}) => ({
	Result: {
		ResultType: 0,
		ResultCode: input.resultCode ?? 0,
		ResultDesc: "The service request is processed successfully.",
		OriginatorConversationID: "oc-query-1",
		ConversationID: "AG_query_1",
		TransactionID: "QRY0000001",
		ResultParameters: {
			ResultParameter: [
				{ Key: "TransactionStatus", Value: input.status },
				{ Key: "ReceiptNo", Value: input.receipt ?? "SLK1ABCDEF" },
				...(input.amount ? [{ Key: "Amount", Value: input.amount }] : []),
			],
		},
	},
});

interface CapturedAccountBalanceEvent {
	type: string;
	object_type?: string;
	object_id?: string;
	data: {
		account_balance?: {
			object: string;
			app: string;
			read_at: number;
		};
	};
}

interface CapturedPayoutJob {
	type: string;
	data: Partial<PayoutResultJobData> & { payout_id: string };
}

const setup = (
	options: {
		issued?: IssuedRequest | null;
		payout?: { id: string } | null;
		queues?: boolean;
	} = {},
) => {
	const store = new Map<string, unknown>();
	if (options.issued !== null) {
		store.set(
			issuedRequestKey(ORIGINATOR),
			options.issued ?? { kind: "b2c", conversation_id: CONVERSATION },
		);
	}
	const redis = {
		get: async <T>(key: string) => {
			// SAFETY: callers read back the type previously stored under this test key.
			return (store.get(key) ?? null) as T | null;
		},
		set: async <T>(key: string, value: T) => {
			store.set(key, value);
		},
	};
	const events: CapturedAccountBalanceEvent[] = [];
	const payout = options.payout === undefined ? PAYOUT : options.payout;
	const internalAdapter = {
		findPayoutByOriginatorConversationId: vi.fn(async (id: string) =>
			id === ORIGINATOR ? payout : null,
		),
		createEvent: vi.fn(async (event: CapturedAccountBalanceEvent) => {
			events.push(event);
			return { id: `evt_${events.length}` };
		}),
		findRefundByProviderReference: vi.fn(async () => null),
		findTransactionByProviderReference: vi.fn(async () => null),
		findProviderEventRecord: vi.fn(async () => null),
	};
	const add = vi.fn(
		async (
			_name: string,
			_job: CapturedPayoutJob,
			_opts?: { jobId?: string },
		) => ({ id: "job_1" }),
	);
	// SAFETY: processDarajaCallback only accesses internalAdapter, internalQueues, and options.redis in these tests.
	const context: Parameters<typeof processDarajaCallback>[0] = {
		internalAdapter,
		internalQueues: options.queues === false ? undefined : { payment: { add } },
		options: { redis },
	} as never;
	return { context, internalAdapter, add, events, store, redis };
};

const jobs = (add: ReturnType<typeof setup>["add"]) =>
	add.mock.calls.map((call) => call[1]);

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(NOW);
});

afterEach(() => {
	vi.useRealTimers();
});

describe("a B2C Result for an issued payout", () => {
	test("enqueues one payout_result job carrying the paid amount, receiver and funds", async () => {
		const { context, add } = setup();

		const outcome = await processDarajaCallback(context, b2cResult());

		expect(outcome).toMatchObject({
			kind: "b2c_result",
			matched: true,
			interim: false,
			payout_id: "po_1",
		});
		expect(add).toHaveBeenCalledTimes(1);
		const [job] = jobs(add);
		expect(job?.type).toBe("payout_result");
		expect(job?.data).toMatchObject({
			payout_id: "po_1",
			provider: "DARAJA",
			source: "result",
			result_code: 0,
			provider_transaction_id: "SLK1ABCDEF",
			paid_amount: 250_000,
			receiver_party_public_name: "254712345678 - JOHN DOE",
			utility_account_funds: 1_500_050,
			working_account_funds: 30_000,
			charges_paid_account_funds: 0,
		});
		expect(job?.data.provider_event_id).toEqual(expect.any(String));
		expect(job?.data.provider_event_payload_hash).toEqual(expect.any(String));
	});

	test("derives the same provider_event_id for a repeated delivery and a new one for another result code", async () => {
		const first = setup();
		const second = setup();
		const failed = setup();

		await processDarajaCallback(first.context, b2cResult());
		await processDarajaCallback(second.context, b2cResult());
		await processDarajaCallback(
			failed.context,
			b2cResult({ ResultCode: 2001, parameters: [] }),
		);

		expect(jobs(first.add)[0]?.data.provider_event_id).toBe(
			jobs(second.add)[0]?.data.provider_event_id,
		);
		expect(jobs(failed.add)[0]?.data.provider_event_id).not.toBe(
			jobs(first.add)[0]?.data.provider_event_id,
		);
		expect(jobs(failed.add)[0]?.data.result_code).toBe(2001);
	});

	test("keeps the provider_event_id stable when only the paid details differ", async () => {
		const first = setup();
		const second = setup();

		await processDarajaCallback(first.context, b2cResult());
		await processDarajaCallback(
			second.context,
			b2cResult({
				parameters: [{ Key: "TransactionAmount", Value: "99.00" }],
			}),
		);

		expect(jobs(first.add)[0]?.data.provider_event_id).toBe(
			jobs(second.add)[0]?.data.provider_event_id,
		);
		expect(jobs(first.add)[0]?.data.provider_event_payload_hash).not.toBe(
			jobs(second.add)[0]?.data.provider_event_payload_hash,
		);
	});

	test("converts a fractional paid amount to minor units", async () => {
		const { context, add } = setup();

		await processDarajaCallback(
			context,
			b2cResult({
				parameters: [{ Key: "TransactionAmount", Value: "1234.56" }],
			}),
		);

		expect(jobs(add)[0]?.data.paid_amount).toBe(123_456);
	});

	test("queues a failed Result with its result code and no paid amount", async () => {
		const { context, add } = setup();

		await processDarajaCallback(
			context,
			b2cResult({ ResultCode: 2001, parameters: [] }),
		);

		const [job] = jobs(add);
		expect(job?.data.result_code).toBe(2001);
		expect(job?.data.paid_amount).toBeUndefined();
		expect(job?.data.source).toBe("result");
	});

	test("enqueues nothing for an interim Result", async () => {
		const { context, add, events } = setup();

		const outcome = await processDarajaCallback(
			context,
			b2cResult({ ResultType: 1 }),
		);

		expect(outcome).toMatchObject({ kind: "b2c_result", interim: true });
		expect(add).not.toHaveBeenCalled();
		expect(events).toHaveLength(0);
	});

	test("refuses a Result whose ConversationID differs from the issued request", async () => {
		const { context, add, events, redis } = setup();

		const outcome = await processDarajaCallback(
			context,
			b2cResult({ ConversationID: "AG_forged" }),
		);

		expect(outcome).toMatchObject({
			kind: "b2c_result",
			matched: false,
			rejection: "conversation_mismatch",
		});
		expect(add).not.toHaveBeenCalled();
		expect(events).toHaveLength(0);
		await expect(findLastAccountBalance(redis, "b2c")).resolves.toBeNull();
	});

	test("accepts a Result that arrives before the acknowledgement stored a ConversationID", async () => {
		const { context, add } = setup({ issued: { kind: "b2c" } });

		const outcome = await processDarajaCallback(context, b2cResult());

		expect(outcome).toMatchObject({ matched: true, payout_id: "po_1" });
		expect(add).toHaveBeenCalledTimes(1);
	});

	test("enqueues nothing when no payout carries the OriginatorConversationID", async () => {
		const { context, add } = setup({ payout: null });

		const outcome = await processDarajaCallback(context, b2cResult());

		expect(outcome).toMatchObject({ kind: "b2c_result", matched: true });
		expect(outcome).not.toHaveProperty("payout_id");
		expect(add).not.toHaveBeenCalled();
	});

	test("enqueues nothing when the request was never issued", async () => {
		const { context, add } = setup({ issued: null });

		const outcome = await processDarajaCallback(context, b2cResult());

		expect(outcome.kind).not.toBe("b2c_result");
		expect(jobs(add).filter((job) => job.type === "payout_result")).toEqual([]);
	});

	test("still records the float and publishes the balance event without a queue", async () => {
		const { context, events, redis } = setup({ queues: false });

		await processDarajaCallback(context, b2cResult());

		expect(events).toHaveLength(1);
		await expect(findLastAccountBalance(redis, "b2c")).resolves.not.toBeNull();
	});
});

describe("B2C account float", () => {
	test("records the reported accounts and publishes account_balance.updated", async () => {
		const { context, events, redis } = setup();

		await processDarajaCallback(context, b2cResult());

		await expect(findLastAccountBalance(redis, "b2c")).resolves.toMatchObject({
			app: "b2c",
			accounts: [
				{ name: "Utility Account", currency: "KES", available: 1_500_050 },
				{ name: "Working Account", currency: "KES", available: 30_000 },
				{ name: "Charges Paid Account", currency: "KES", available: 0 },
			],
		});
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			type: "account_balance.updated",
			object_type: "account_balance",
			object_id: "b2c",
		});
		expect(events[0]?.data.account_balance).toMatchObject({
			object: "account_balance",
			app: "b2c",
			read_at: Math.floor(NOW.getTime() / 1000),
		});
	});

	test("records and publishes nothing for a Result that reports no funds", async () => {
		const { context, events, redis } = setup();

		await processDarajaCallback(
			context,
			b2cResult({
				parameters: [{ Key: "TransactionAmount", Value: "2500.00" }],
			}),
		);

		expect(events).toHaveLength(0);
		await expect(findLastAccountBalance(redis, "b2c")).resolves.toBeNull();
	});

	test("keeps accounts an earlier Result reported when a later one omits them", async () => {
		const { context, redis } = setup();
		await processDarajaCallback(context, b2cResult());

		await processDarajaCallback(
			context,
			b2cResult({
				parameters: [
					{ Key: "B2CUtilityAccountAvailableFunds", Value: "100.00" },
				],
			}),
		);

		const last = await findLastAccountBalance(redis, "b2c");
		expect(last?.accounts).toEqual([
			{ name: "Working Account", currency: "KES", available: 30_000 },
			{ name: "Charges Paid Account", currency: "KES", available: 0 },
			{ name: "Utility Account", currency: "KES", available: 10_000 },
		]);
	});
});

describe("an Account Balance Result", () => {
	const balanceBody = (conversation = "AG_bal_1") => ({
		Result: {
			ResultType: 0,
			ResultCode: 0,
			ResultDesc: "The service request is processed successfully.",
			OriginatorConversationID: "oc-bal-1",
			ConversationID: conversation,
			TransactionID: "QBL0000000",
			ResultParameters: {
				ResultParameter: [
					{
						Key: "AccountBalance",
						Value:
							"Utility Account|KES|1500.00|1500.00|0.00|0.00&Working Account|KES|20.00|20.00|0.00|0.00",
					},
				],
			},
		},
	});

	const withIssuedBalance = (app: "primary" | "b2c") => {
		const ctx = setup({ issued: null });
		ctx.store.set(issuedRequestKey("oc-bal-1"), {
			kind: "account_balance",
			conversation_id: "AG_bal_1",
			app,
		});
		return ctx;
	};

	test("records the balance under its app and publishes account_balance.updated", async () => {
		const { context, events, redis } = withIssuedBalance("b2c");

		await processDarajaCallback(context, balanceBody());

		await expect(findLastAccountBalance(redis, "b2c")).resolves.toMatchObject({
			accounts: [
				{ name: "Utility Account", available: 150_000 },
				{ name: "Working Account", available: 2_000 },
			],
		});
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			type: "account_balance.updated",
			object_id: "b2c",
		});
	});

	test("publishes nothing when the ConversationID differs", async () => {
		const { context, events, redis } = withIssuedBalance("primary");

		await processDarajaCallback(context, balanceBody("AG_other"));

		expect(events).toHaveLength(0);
		await expect(findLastAccountBalance(redis, "primary")).resolves.toBeNull();
	});
});

describe("a B2C Timeout", () => {
	test("enqueues one payout_status_check for the payout", async () => {
		const { context, add } = setup();

		const outcome = await processDarajaCallback(context, {
			OriginatorConversationID: ORIGINATOR,
			ResultDesc: "The service request timed out",
		});

		expect(outcome).toMatchObject({
			kind: "b2c_timeout",
			matched: true,
			payout_id: "po_1",
			originator_conversation_id: ORIGINATOR,
		});
		expect(jobs(add)).toEqual([
			{ type: "payout_check", data: { payout_id: "po_1" } },
		]);
	});

	test("enqueues nothing when no payout carries the id", async () => {
		const { context, add } = setup({ payout: null });

		const outcome = await processDarajaCallback(context, {
			OriginatorConversationID: ORIGINATOR,
		});

		expect(outcome).toMatchObject({ kind: "b2c_timeout", matched: true });
		expect(add).not.toHaveBeenCalled();
	});

	test("leaves a timeout for an unissued id with the Transaction Status timeouts", async () => {
		const { context, add } = setup({ issued: null });

		const outcome = await processDarajaCallback(context, {
			OriginatorConversationID: ORIGINATOR,
		});

		expect(outcome.kind).toBe("transaction_status_timeout");
		expect(add).not.toHaveBeenCalled();
	});
});

describe("a Transaction Status Result for a payout", () => {
	const withIssuedQuery = (
		originalConversationId: string | null = ORIGINATOR,
	) => {
		const ctx = setup({ issued: null });
		ctx.store.set(issuedTransactionStatusQueryKey("oc-query-1"), {
			original_conversation_id: originalConversationId,
		});
		return ctx;
	};

	test("enqueues a payout_result with source status when the payment completed", async () => {
		const { context, add } = withIssuedQuery();

		const outcome = await processDarajaCallback(
			context,
			statusResult({ status: "Completed", amount: "2500.00" }),
		);

		expect(outcome).toMatchObject({
			kind: "transaction_status",
			matched: true,
			payout_id: "po_1",
			payout_result_queued: true,
		});
		expect(add).toHaveBeenCalledTimes(1);
		const [job] = jobs(add);
		expect(job?.type).toBe("payout_result");
		expect(job?.data).toMatchObject({
			payout_id: "po_1",
			source: "status",
			result_code: 0,
			provider_transaction_id: "SLK1ABCDEF",
			paid_amount: 250_000,
		});
	});

	test.each(["Declined", "Cancelled", "Canceled", "Expired"])(
		"enqueues a failing payout_result when the status is %s",
		async (status) => {
			const { context, add } = withIssuedQuery();

			const outcome = await processDarajaCallback(
				context,
				statusResult({ status }),
			);

			expect(outcome).toMatchObject({ payout_result_queued: true });
			expect(jobs(add)[0]?.data).toMatchObject({
				source: "status",
				result_code: status,
			});
		},
	);

	test.each(["Pending", "Reversed", "Processing", ""])(
		"enqueues nothing when the status is %j",
		async (status) => {
			const { context, add } = withIssuedQuery();

			const outcome = await processDarajaCallback(
				context,
				statusResult({ status }),
			);

			expect(outcome).toMatchObject({
				matched: true,
				payout_id: "po_1",
				payout_result_queued: false,
			});
			expect(add).not.toHaveBeenCalled();
		},
	);

	test("enqueues nothing when the query itself failed", async () => {
		const { context, add } = withIssuedQuery();

		const outcome = await processDarajaCallback(
			context,
			statusResult({ status: "Completed", resultCode: 2001 }),
		);

		expect(outcome).toMatchObject({ payout_result_queued: false });
		expect(add).not.toHaveBeenCalled();
	});

	test("uses one provider_event_id per payout and status, so a repeated delivery dedupes", async () => {
		const first = withIssuedQuery();
		const second = withIssuedQuery();
		const failed = withIssuedQuery();

		await processDarajaCallback(
			first.context,
			statusResult({ status: "Completed" }),
		);
		await processDarajaCallback(
			second.context,
			statusResult({ status: "Completed" }),
		);
		await processDarajaCallback(
			failed.context,
			statusResult({ status: "Declined" }),
		);

		const id = (ctx: ReturnType<typeof setup>) =>
			jobs(ctx.add)[0]?.data.provider_event_id;
		expect(id(first)).toBe(id(second));
		expect(id(failed)).not.toBe(id(first));
		expect(first.add.mock.calls[0]?.[2]).toMatchObject({
			jobId: expect.stringMatching(/^payout-result-/),
		});
		expect(first.add.mock.calls[0]?.[2]).toEqual(second.add.mock.calls[0]?.[2]);
	});

	test("does not touch a payout when the query named no original conversation", async () => {
		const { context, add, internalAdapter } = withIssuedQuery(null);

		await processDarajaCallback(context, statusResult({ status: "Completed" }));

		expect(
			internalAdapter.findPayoutByOriginatorConversationId,
		).not.toHaveBeenCalled();
		expect(jobs(add).filter((job) => job.type === "payout_result")).toEqual([]);
	});

	test("does not match a payout the query does not name", async () => {
		const { context, add } = withIssuedQuery("oc-someone-else");

		const outcome = await processDarajaCallback(
			context,
			statusResult({ status: "Completed" }),
		);

		expect(outcome).not.toHaveProperty("payout_id");
		expect(jobs(add).filter((job) => job.type === "payout_result")).toEqual([]);
	});
});
