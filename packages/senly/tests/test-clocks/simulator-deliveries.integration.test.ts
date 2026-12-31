import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createQueues } from "@/core/queue/queues/queue.config";
import { drainTestClock } from "@/core/test-clocks/drain";
import type { InternalAdapter } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { partialFake } from "@/test-support/partial-fake";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const skip = redisUnavailableReason();
const CLOCK_ID = "test_clocks_0190a3b2-0000-7000-8000-000000000002";
const OTHER_CLOCK_ID = "test_clocks_0190a3b2-0000-7000-8000-000000000003";

describe.skipIf(skip !== null)("simulator deliveries (real Redis)", () => {
	let redis: TestRedis;
	let sender: InternalQueues;
	let drainer: InternalQueues;

	beforeAll(async () => {
		redis = await createTestRedis();
		const prefix = `test-deliveries-${Math.trunc(process.hrtime()[1]).toString(36)}`;
		sender = createQueues({ connection: redis.connection, prefix });
		drainer = createQueues({ connection: redis.connection, prefix });
	}, 60_000);

	afterAll(async () => {
		await Promise.allSettled(
			[...Object.values(sender ?? {}), ...Object.values(drainer ?? {})].map(
				(queue) => queue?.close(),
			),
		);
		await redis?.teardown();
	});

	it("shows a callback in flight in one process to a drain in another", async () => {
		const job = await sender.payment.add("refund_check", {
			type: "refund_check",
			data: { refund_id: "refund_1" },
		});
		const seen = Promise.withResolvers<void>();
		const deps = {
			queues: drainer,
			internalAdapter: partialFake<InternalAdapter>({
				findRefundById: async () => {
					seen.resolve();
					return { test_clock_id: CLOCK_ID };
				},
			}),
		};
		let drained = false;
		const pending = drainTestClock(deps, CLOCK_ID).then(() => {
			drained = true;
		});
		try {
			await seen.promise;
			await drainTestClock(deps, OTHER_CLOCK_ID);
			expect(drained).toBe(false);
		} finally {
			await job.remove();
			await pending;
		}
		expect(drained).toBe(true);
	});
});
