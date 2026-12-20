import { setDefaultTimeout } from "bun:test";

import { PayoutStatus } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import {
	handlePayoutStatusCheck,
	sweepStalePayouts,
} from "@/core/payouts/status";
import { DARAJA_PROVIDER_ACCOUNT_ID } from "@/core/providers/daraja/idempotency";
import { issuedTransactionStatusQueryKey } from "@/core/providers/daraja/status-query";
import type { PayoutRecord } from "@/core/types/context";
import type { PayoutHarness } from "@/test-support/payout-harness";
import { createPayoutHarness } from "@/test-support/payout-harness";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

const STALE = 120;

type PayoutProviderMeta = {
	initiation_outcome?: string;
	reconciliation?: {
		pending?: boolean;
		reason?: string;
		status_query_initiated?: boolean;
	};
};

const meta = (payout: PayoutRecord): PayoutProviderMeta => {
	// SAFETY: payout provider_metadata is stored as a JSON object or null.
	return (payout.provider_metadata ?? {}) as PayoutProviderMeta;
};

const sentLongAgo = () => ({
	payout_requested_at_ms: Date.now() - 3 * 3_600_000,
});

describe.skipIf(skip !== null)("payout status sweep (real PostgreSQL)", () => {
	setDefaultTimeout(60_000);
	let h: PayoutHarness;

	beforeAll(async () => {
		h = await createPayoutHarness();
	}, 120_000);

	afterAll(async () => {
		await h?.teardown();
	});

	beforeEach(async () => {
		await h.resetState();
	}, 60_000);

	const sweep = async (limit = 50) => {
		const errors: Array<{ payoutId: string; error: Error }> = [];
		const summary = await sweepStalePayouts(
			h.context,
			h.kit.internalAdapter,
			h.kit.adapter,
			h.queues,
			h.darajaClientFor,
			{
				limit,
				onError: (payoutId, error) => errors.push({ payoutId, error }),
			},
		);
		return { summary, errors };
	};

	const statusCheck = (payoutId: string) =>
		handlePayoutStatusCheck(
			{ payout_id: payoutId },
			h.context,
			h.kit.internalAdapter,
			h.kit.adapter,
			h.darajaClientFor,
		);

	const isFresh = async (payoutId: string) => {
		const { rows } = await h.kit.pool.query<{ fresh: boolean }>(
			"select updated_at > now() - interval '5 minutes' as fresh from payouts where id = $1",
			[stripPrefix(payoutId)],
		);
		return rows[0]?.fresh;
	};

	describe("a stale acknowledged payout", () => {
		test("queries Transaction Status by the originator conversation id and flags it for reconciliation", async () => {
			h.client.transactionStatusQuery.mockResolvedValue({
				OriginatorConversationID: "q_fixed",
				ConversationID: "AG_q",
				ResponseCode: "0",
				ResponseDescription: "Accept the service request successfully.",
			});
			const payout = await h.seedPayout({
				conversationId: "AG_acknowledged",
				providerMetadata: sentLongAgo(),
				minutesSinceUpdate: STALE,
			});

			const { summary, errors } = await sweep();

			expect(summary).toEqual({
				candidates: 1,
				queried: 1,
				queryFailed: 0,
				errored: 0,
				reenqueued: 0,
			});
			expect(errors).toEqual([]);
			expect(h.client.transactionStatusQuery).toHaveBeenCalledTimes(1);
			expect(h.client.transactionStatusQuery).toHaveBeenCalledWith(
				{
					original_conversation_id: payout.originator_conversation_id,
				},
				{ signal: expect.any(AbortSignal) },
			);
			expect(
				h.redisStore.get(issuedTransactionStatusQueryKey("q_fixed")),
			).toEqual({
				original_conversation_id: payout.originator_conversation_id,
			});
			const flagged = await h.reload(payout.id);
			expect(flagged.status).toBe(PayoutStatus.PROCESSING);
			expect(meta(flagged).reconciliation).toMatchObject({
				pending: true,
				reason: "payout_result_not_received",
				status_query_initiated: true,
			});
		});

		test("queries a payout that an exhausted Result job flagged, keeping the flag's reason", async () => {
			const payout = await h.seedPayout({
				conversationId: "AG_acknowledged",
				providerMetadata: {
					...sentLongAgo(),
					reconciliation: {
						pending: true,
						reason: "payout_result_unapplied",
					},
				},
				lastError: { code: "payout_result_unapplied" },
				minutesSinceUpdate: STALE,
			});

			const { summary } = await sweep();

			expect(summary.queried).toBe(1);
			expect(h.client.transactionStatusQuery).toHaveBeenCalledWith(
				{
					original_conversation_id: payout.originator_conversation_id,
				},
				{ signal: expect.any(AbortSignal) },
			);
			expect(meta(await h.reload(payout.id)).reconciliation).toMatchObject({
				pending: true,
				reason: "payout_result_unapplied",
				status_query_initiated: true,
			});
		});
	});

	describe("a stale payout whose request was never sent", () => {
		test("re-queues the initiation job and queries nothing", async () => {
			const payout = await h.seedPayout({ minutesSinceUpdate: STALE });

			const { summary } = await sweep();

			expect(summary).toEqual({
				candidates: 1,
				queried: 0,
				queryFailed: 0,
				errored: 0,
				reenqueued: 1,
			});
			expect(h.jobs).toEqual([
				{
					name: "payment:payout_send",
					data: {
						type: "payout_send",
						data: {
							payout_id: payout.id,
						},
					},
					opts: { jobId: `payout-send-${payout.id}`, attempts: 1 },
				},
			]);
			expect(h.client.transactionStatusQuery).not.toHaveBeenCalled();
			const unchanged = await h.reload(payout.id);
			expect(unchanged.status).toBe(PayoutStatus.PROCESSING);
			expect(meta(unchanged).reconciliation).toBeUndefined();
		});
	});

	describe("a stale payout whose request was claimed", () => {
		test("flags the outcome as unknown, then queries Transaction Status", async () => {
			const payout = await h.seedPayout({
				providerMetadata: sentLongAgo(),
				minutesSinceUpdate: STALE,
			});

			const { summary } = await sweep();

			expect(summary).toMatchObject({ queried: 1, reenqueued: 0 });
			expect(h.client.transactionStatusQuery).toHaveBeenCalledWith(
				{
					original_conversation_id: payout.originator_conversation_id,
				},
				{ signal: expect.any(AbortSignal) },
			);
			expect(h.jobs).toEqual([]);
			const flagged = await h.reload(payout.id);
			expect(flagged.status).toBe(PayoutStatus.PROCESSING);
			expect(flagged.conversation_id).toBeNull();
			expect(flagged.last_error?.code).toBe("payout_outcome_unknown");
			expect(meta(flagged)).toMatchObject({
				initiation_outcome: "unknown",
				reconciliation: {
					pending: true,
					reason: "payout_result_not_received",
					status_query_initiated: true,
				},
			});
		});

		test("queries a payout already held as outcome_unknown and keeps its error", async () => {
			const payout = await h.seedPayout({
				providerMetadata: {
					...sentLongAgo(),
					initiation_outcome: "unknown",
				},
				lastError: { code: "payout_outcome_unknown" },
				minutesSinceUpdate: STALE,
			});

			await sweep();

			expect(h.client.transactionStatusQuery).toHaveBeenCalledTimes(1);
			const flagged = await h.reload(payout.id);
			expect(flagged.last_error?.code).toBe("payout_outcome_unknown");
			expect(meta(flagged).reconciliation).toMatchObject({ pending: true });
		});
	});

	describe("which payouts the sweep reads", () => {
		test("skips a payout updated less than 30 minutes ago", async () => {
			const payout = await h.seedPayout({
				conversationId: "AG_acknowledged",
				providerMetadata: sentLongAgo(),
				minutesSinceUpdate: 10,
			});

			const { summary } = await sweep();

			expect(summary.candidates).toBe(0);
			expect(h.client.transactionStatusQuery).not.toHaveBeenCalled();
			expect(h.jobs).toEqual([]);
			expect(meta(await h.reload(payout.id)).reconciliation).toBeUndefined();
		});

		test("skips a payout that belongs to a test clock", async () => {
			const payout = await h.seedPayout({
				conversationId: "AG_acknowledged",
				providerMetadata: sentLongAgo(),
				minutesSinceUpdate: STALE,
				testClock: true,
			});

			const { summary } = await sweep();

			expect(summary.candidates).toBe(0);
			expect(h.client.transactionStatusQuery).not.toHaveBeenCalled();
			expect(meta(await h.reload(payout.id)).reconciliation).toBeUndefined();
		});

		test.each(["PENDING", "FAILED", "CANCELED"] as const)(
			"skips a stale %s payout",
			async (status) => {
				const payout = await h.seedPayout({
					status,
					minutesSinceUpdate: STALE,
				});

				const { summary } = await sweep();

				expect(summary.candidates).toBe(0);
				expect(h.jobs).toEqual([]);
				expect((await h.reload(payout.id)).status).toBe(status);
			},
		);

		test("reads the oldest payouts first and no more than the limit", async () => {
			const newest = await h.seedPayout({
				conversationId: "AG_new",
				providerMetadata: sentLongAgo(),
				minutesSinceUpdate: 60,
			});
			const oldest = await h.seedPayout({
				conversationId: "AG_old",
				providerMetadata: sentLongAgo(),
				minutesSinceUpdate: 600,
			});
			const middle = await h.seedPayout({
				conversationId: "AG_mid",
				providerMetadata: sentLongAgo(),
				minutesSinceUpdate: 300,
			});

			const { summary } = await sweep(2);

			expect(summary).toMatchObject({ candidates: 2, queried: 2 });
			expect(h.client.transactionStatusQuery.mock.calls).toEqual([
				[
					{ original_conversation_id: oldest.originator_conversation_id },
					{ signal: expect.any(AbortSignal) },
				],
				[
					{ original_conversation_id: middle.originator_conversation_id },
					{ signal: expect.any(AbortSignal) },
				],
			]);
			expect(meta(await h.reload(newest.id)).reconciliation).toBeUndefined();
		});
	});

	describe("a payout that stays PROCESSING", () => {
		test("never fails a payout by age", async () => {
			const sent = await h.seedPayout({
				conversationId: "AG_acknowledged",
				providerMetadata: sentLongAgo(),
				minutesSinceUpdate: 90 * 24 * 60,
			});
			const unsent = await h.seedPayout({ minutesSinceUpdate: 90 * 24 * 60 });

			await sweep();

			for (const payout of [sent, unsent]) {
				const still = await h.reload(payout.id);
				expect(still.status).toBe(PayoutStatus.PROCESSING);
				expect(still.failed_at).toBeNull();
				expect(await h.eventTypes(payout.id)).toEqual([]);
			}
		});

		test("never fails a payout when the status query fails", async () => {
			h.client.transactionStatusQuery.mockRejectedValue(new Error("boom"));
			const payout = await h.seedPayout({
				conversationId: "AG_acknowledged",
				providerMetadata: sentLongAgo(),
				minutesSinceUpdate: STALE,
			});

			await sweep();

			const still = await h.reload(payout.id);
			expect(still.status).toBe(PayoutStatus.PROCESSING);
			expect(still.failed_at).toBeNull();
			expect(await h.eventTypes(payout.id)).toEqual([]);
		});
	});

	describe("a failing status query", () => {
		test("marks the payout for reconciliation without a query and counts the failure", async () => {
			h.client.transactionStatusQuery.mockRejectedValue(new Error("boom"));
			const payout = await h.seedPayout({
				conversationId: "AG_acknowledged",
				providerMetadata: sentLongAgo(),
				minutesSinceUpdate: STALE,
			});

			const { summary, errors } = await sweep();

			expect(summary).toEqual({
				candidates: 1,
				queried: 0,
				queryFailed: 1,
				errored: 0,
				reenqueued: 0,
			});
			expect(errors).toEqual([]);
			expect(h.logged.warn).toHaveLength(1);
			expect(meta(await h.reload(payout.id)).reconciliation).toMatchObject({
				pending: true,
				reason: "payout_result_not_received",
				status_query_initiated: false,
			});
		});

		test("leaves a claimed request unmarked when the query fails", async () => {
			h.client.transactionStatusQuery.mockRejectedValue(new Error("boom"));
			const payout = await h.seedPayout({
				providerMetadata: sentLongAgo(),
				minutesSinceUpdate: STALE,
			});

			const { summary } = await sweep();

			expect(summary.queryFailed).toBe(1);
			const held = await h.reload(payout.id);
			expect(held.status).toBe(PayoutStatus.PROCESSING);
			expect(held.last_error).toBeNull();
			expect(meta(held).initiation_outcome).toBeUndefined();
			expect(meta(held).reconciliation).toBeUndefined();
			expect(await isFresh(payout.id)).toBe(true);
		});
	});

	describe("a payout that waits for an operator", () => {
		test("skips a payout flagged with an amount mismatch but still bumps its updated_at", async () => {
			const payout = await h.seedPayout({
				conversationId: "AG_acknowledged",
				providerMetadata: {
					...sentLongAgo(),
					reconciliation: { pending: true, reason: "payout_amount_mismatch" },
				},
				lastError: { code: "payout_amount_mismatch" },
				minutesSinceUpdate: STALE,
			});

			const { summary } = await sweep();

			expect(summary).toEqual({
				candidates: 1,
				queried: 0,
				queryFailed: 0,
				errored: 0,
				reenqueued: 0,
			});
			expect(h.client.transactionStatusQuery).not.toHaveBeenCalled();
			expect(h.jobs).toEqual([]);
			expect(meta(await h.reload(payout.id)).reconciliation).toMatchObject({
				reason: "payout_amount_mismatch",
			});
			expect(await isFresh(payout.id)).toBe(true);
		});
	});

	describe("an unreadable send state", () => {
		test("holds the payout and neither queries nor re-queues it", async () => {
			const payout = await h.seedPayout({
				providerMetadata: { payout_requested_at_ms: "soon" },
				minutesSinceUpdate: STALE,
			});

			const { summary } = await sweep();

			expect(summary).toMatchObject({
				candidates: 1,
				queried: 0,
				reenqueued: 0,
			});
			expect(h.client.transactionStatusQuery).not.toHaveBeenCalled();
			expect(h.jobs).toEqual([]);
			const held = await h.reload(payout.id);
			expect(held.status).toBe(PayoutStatus.PROCESSING);
			expect(held.last_error?.code).toBe("send_state_unreadable");
			expect(h.logged.error).toHaveLength(1);
		});
	});

	describe("the sweep itself", () => {
		test("bumps updated_at so the next sweep does not read the payout again", async () => {
			const payout = await h.seedPayout({
				conversationId: "AG_acknowledged",
				providerMetadata: sentLongAgo(),
				minutesSinceUpdate: STALE,
			});
			expect(await isFresh(payout.id)).toBe(false);

			await sweep();
			const again = await sweep();

			expect(await isFresh(payout.id)).toBe(true);
			expect(again.summary.candidates).toBe(0);
			expect(h.client.transactionStatusQuery).toHaveBeenCalledTimes(1);
		});

		test("reports a failed re-queue and still handles the other payouts", async () => {
			h.failQueueAdd((name) => name === "payment:payout_send");
			const unsent = await h.seedPayout({ minutesSinceUpdate: 600 });
			const sent = await h.seedPayout({
				conversationId: "AG_acknowledged",
				providerMetadata: sentLongAgo(),
				minutesSinceUpdate: 300,
			});

			const { summary, errors } = await sweep();

			expect(summary).toMatchObject({
				candidates: 2,
				queried: 1,
				errored: 1,
				reenqueued: 0,
			});
			expect(errors).toHaveLength(1);
			expect(errors[0]?.payoutId).toBe(unsent.id);
			expect(errors[0]?.error.message).toMatch(/queue refused/);
			expect(h.client.transactionStatusQuery).toHaveBeenCalledWith(
				{
					original_conversation_id: sent.originator_conversation_id,
				},
				{ signal: expect.any(AbortSignal) },
			);
			expect(await isFresh(unsent.id)).toBe(true);
		});
	});

	describe("a status check job", () => {
		test("queries an acknowledged payout and flags it for reconciliation", async () => {
			const payout = await h.seedPayout({
				conversationId: "AG_acknowledged",
				providerMetadata: sentLongAgo(),
			});

			await statusCheck(payout.id);

			expect(h.client.transactionStatusQuery).toHaveBeenCalledWith(
				{
					original_conversation_id: payout.originator_conversation_id,
				},
				{ signal: expect.any(AbortSignal) },
			);
			expect(meta(await h.reload(payout.id)).reconciliation).toMatchObject({
				pending: true,
				status_query_initiated: true,
			});
		});

		test("queries a payout held as outcome_unknown and keeps the unknown outcome", async () => {
			const payout = await h.seedPayout({
				providerMetadata: {
					...sentLongAgo(),
					initiation_outcome: "unknown",
				},
				lastError: { code: "payout_outcome_unknown" },
			});

			await statusCheck(payout.id);

			expect(h.client.transactionStatusQuery).toHaveBeenCalledTimes(1);
			const held = await h.reload(payout.id);
			expect(held.last_error?.code).toBe("payout_outcome_unknown");
			expect(meta(held)).toMatchObject({
				initiation_outcome: "unknown",
				reconciliation: { pending: true, status_query_initiated: true },
			});
		});

		test("queries again when the payout is already flagged and keeps the flag's reason", async () => {
			const payout = await h.seedPayout({
				conversationId: "AG_acknowledged",
				providerMetadata: {
					reconciliation: {
						pending: true,
						reason: "payout_result_unapplied",
						status_query_initiated: false,
					},
				},
			});

			await statusCheck(payout.id);

			expect(h.client.transactionStatusQuery).toHaveBeenCalledTimes(1);
			expect(meta(await h.reload(payout.id)).reconciliation).toMatchObject({
				pending: true,
				reason: "payout_result_unapplied",
				status_query_initiated: true,
			});
		});

		test("queries nothing for a payout whose request was never sent", async () => {
			const payout = await h.seedPayout();

			await statusCheck(payout.id);

			expect(h.client.transactionStatusQuery).not.toHaveBeenCalled();
			expect(meta(await h.reload(payout.id)).reconciliation).toBeUndefined();
		});

		test.each(["PENDING", "FAILED", "CANCELED"] as const)(
			"queries nothing for a %s payout",
			async (status) => {
				const payout = await h.seedPayout({
					status,
					conversationId: "AG_acknowledged",
				});

				await statusCheck(payout.id);

				expect(h.client.transactionStatusQuery).not.toHaveBeenCalled();
			},
		);

		test("queries nothing for a payout that waits for an operator", async () => {
			const payout = await h.seedPayout({
				conversationId: "AG_acknowledged",
				lastError: { code: "payout_amount_mismatch" },
			});

			await statusCheck(payout.id);

			expect(h.client.transactionStatusQuery).not.toHaveBeenCalled();
		});

		test("queries nothing when the send state is unreadable", async () => {
			const payout = await h.seedPayout({
				providerMetadata: { payout_attempts: "two" },
			});

			await statusCheck(payout.id);

			expect(h.client.transactionStatusQuery).not.toHaveBeenCalled();
		});

		test("returns quietly for a payout that does not exist", async () => {
			await expect(
				statusCheck(`po_${crypto.randomUUID()}`),
			).resolves.toBeUndefined();
			expect(h.client.transactionStatusQuery).not.toHaveBeenCalled();
		});

		test("rejects when the query fails so the job retries, leaving the payout unmarked", async () => {
			h.client.transactionStatusQuery.mockRejectedValue(new Error("boom"));
			const payout = await h.seedPayout({
				conversationId: "AG_acknowledged",
				providerMetadata: sentLongAgo(),
			});

			await expect(statusCheck(payout.id)).rejects.toThrow("boom");

			expect(meta(await h.reload(payout.id)).reconciliation).toBeUndefined();
		});
	});
});
