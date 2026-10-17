import type { Job } from "bullmq";
import { describe, expect, it } from "vitest";

import { realClock } from "@/core/context/clock";
import { drainTestClock } from "@/core/test-clocks/drain";
import type { InternalAdapter } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";

const CLOCK_ID = "test_clocks_0190a3b2-0000-7000-8000-000000000001";

const paymentJob = (attemptsMade: number) =>
	({
		data: { type: "callback", data: { payment_intent_id: "pi_1" } },
		attemptsMade,
		timestamp: realClock.now().getTime(),
		processedOn: realClock.now().getTime(),
		delay: 1_000,
	}) as unknown as Job;

/** Each poll reads the payment queue's runnable and delayed jobs once; the last poll repeats. */
const scriptedDeps = (polls: { runnable?: Job[]; delayed?: Job[] }[]) => {
	let poll = -1;
	const current = () => polls[Math.min(poll, polls.length - 1)]!;
	const idle = {
		getJobs: async () => [],
		getDelayed: async () => [],
	};
	const payment = {
		qualifiedName: "bull:test-payment",
		getBackend: () => ({
			client: Promise.resolve({ hgetall: async () => ({}) }),
		}),
		getJobs: async () => {
			poll += 1;
			return current().runnable ?? [];
		},
		getDelayed: async () => current().delayed ?? [],
	};
	// SAFETY: the drain reads only these members of the queues and the adapter.
	const deps = {
		queues: {
			payment,
			invoice: idle,
			subscription: idle,
		} as unknown as InternalQueues,
		internalAdapter: {
			findPaymentIntentById: async () => ({ test_clock_id: CLOCK_ID }),
		} as unknown as InternalAdapter,
	};
	return { deps, polls: () => poll + 1 };
};

describe("drainTestClock", () => {
	it("waits for a clocked job retrying after a backoff", async () => {
		const retrying = paymentJob(1);
		const { deps, polls } = scriptedDeps([
			{ delayed: [retrying] },
			{ delayed: [retrying] },
			{},
		]);

		await drainTestClock(deps, CLOCK_ID);

		expect(polls()).toBe(4);
	});

	it("leaves scheduled delayed jobs to the due-event finder", async () => {
		const { deps, polls } = scriptedDeps([{ delayed: [paymentJob(0)] }]);

		await drainTestClock(deps, CLOCK_ID);

		expect(polls()).toBe(2);
	});

	it("needs two empty polls in a row, so a follow-up enqueued between reads is not missed", async () => {
		const { deps, polls } = scriptedDeps([
			{},
			{ runnable: [paymentJob(0)] },
			{},
		]);

		await drainTestClock(deps, CLOCK_ID);

		expect(polls()).toBe(4);
	});
});
