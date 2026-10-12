// Two queue sets on separate connections stand in for two Senly processes sharing one Redis.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { drainDeliveries } from "@/core/providers/daraja/simulator";
import {
	pendingDeliveryCount,
	scheduleDelivery,
} from "@/core/providers/daraja/simulator/deliver";
import { createQueues } from "@/core/queue/queues/queue.config";
import type { InternalQueues } from "@/core/types/queues.interface";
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
		let release!: () => void;
		const released = new Promise<void>((resolve) => {
			release = resolve;
		});
		await scheduleDelivery({
			testClockId: CLOCK_ID,
			queues: sender,
			deliver: async () => {
				await released;
				return new Response("ok");
			},
			url: "http://localhost:3000/callback",
			// SAFETY: the stub `deliver` never reads the body.
			body: { Body: { stkCallback: {} } } as never,
		});

		expect(await pendingDeliveryCount(drainer, CLOCK_ID)).toBe(1);
		expect(await pendingDeliveryCount(drainer, OTHER_CLOCK_ID)).toBe(0);

		release();
		await drainDeliveries(CLOCK_ID);
		await vi.waitFor(async () =>
			expect(await pendingDeliveryCount(drainer, CLOCK_ID)).toBe(0),
		);
	});
});
