import { setDefaultTimeout } from "bun:test";

import { ProviderRequestStatus } from "@senly/machines";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { sweepStalePayouts } from "@/core/payouts/status";
import {
	createPayoutHarness,
	type PayoutHarness,
} from "@/test-support/payout-harness";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

describe.skipIf(integrationUnavailableReason() !== null)(
	"configured payout recovery (real PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		let h: PayoutHarness;
		beforeAll(async () => {
			h = await createPayoutHarness();
		}, 120000);
		afterAll(async () => {
			await h?.teardown();
		});
		beforeEach(async () => {
			await h.resetState();
		});
		const sweep = (
			limit = 20,
			onError: (id: string, error: Error) => void = (_, error) => {
				throw error;
			},
		) =>
			sweepStalePayouts(h.context, h.kit.internalAdapter, h.queues, {
				limit,
				onError,
			});
		test("only confirmed unsent payouts can return to the send queue", async () => {
			const stale = { minutesSinceUpdate: 70 };
			const unsent = await h.seedPayout({
				...stale,
				sendStatus: ProviderRequestStatus.NOT_SENT,
			});
			for (const sendStatus of [
				ProviderRequestStatus.SENT,
				ProviderRequestStatus.ANSWERED,
				ProviderRequestStatus.OUTCOME_UNKNOWN,
			])
				await h.seedPayout({ ...stale, sendStatus });
			await h.seedPayout({
				...stale,
				sendStatus: ProviderRequestStatus.NOT_SENT,
				conversationId: "remote",
			});
			await h.seedPayout({
				...stale,
				sendStatus: ProviderRequestStatus.EXHAUSTED,
			});
			await h.seedPayout({
				...stale,
				providerMetadata: { reconciliation: { pending: true } },
			});
			const unbound = await h.seedPayout({
				...stale,
				sendStatus: ProviderRequestStatus.NOT_SENT,
			});
			await h.kit.pool.query(
				"update payouts set provider_metadata=null where id=$1",
				[stripPrefix(unbound.id)],
			);
			expect(await sweep()).toMatchObject({
				queried: 3,
				reenqueued: 1,
				errored: 0,
			});
			expect(h.jobs).toHaveLength(4);
			expect(
				h.jobs.filter((j) => j.name === "payment:payout_send"),
			).toMatchObject([{ data: { data: { payout_id: unsent.id } } }]);
			expect(await sweep()).toMatchObject({ candidates: 0 });
			expect(h.send).not.toHaveBeenCalled();
		});
		test("uses oldest-first pages, leaves test clocks and recent payouts alone, and isolates queue failures", async () => {
			const first = await h.seedPayout({
				minutesSinceUpdate: 120,
				sendStatus: ProviderRequestStatus.NOT_SENT,
			});
			await h.seedPayout({ minutesSinceUpdate: 60 });
			await h.seedPayout({ minutesSinceUpdate: 15 });
			await h.seedPayout({ minutesSinceUpdate: 125, testClock: true });
			h.failQueueAdd((name) => name === "payment:payout_send");
			const errors: string[] = [];
			expect(await sweep(1, (id) => errors.push(id))).toMatchObject({
				candidates: 1,
				errored: 1,
			});
			expect(errors).toEqual([first.id]);
			expect(await sweep()).toMatchObject({ candidates: 1, queried: 1 });
			expect((await h.reload(first.id)).status).toBe("PROCESSING");
		});
	},
);
