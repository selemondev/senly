// BullMQ validates custom job ids only when a job is added, so these run against a real queue.
import { PaymentProviders } from "@senly/shared";
import { Queue } from "bullmq";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { benefitDeliveryJobId } from "@/core/plugins/job-ids";
import {
	enqueueEmail,
	enqueuePaymentStatusCheck,
	enqueueSubscriptionRenewal,
	enqueueTestClockAdvance,
} from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const skip = redisUnavailableReason();

describe.skipIf(skip !== null)("custom job ids (real Redis + BullMQ)", () => {
	let redis: TestRedis;
	let queues: InternalQueues;
	let pluginQueue: Queue;

	beforeAll(async () => {
		redis = await createTestRedis();
		const prefix = `test-job-ids-${Math.trunc(process.hrtime()[1]).toString(36)}`;
		queues = createQueues({
			connection: redis.connection,
			prefix,
			testClocks: true,
			email: true,
		});
		pluginQueue = new Queue(`${prefix}-plugin`, {
			connection: redis.connection,
		});
	}, 60_000);

	afterAll(async () => {
		await Promise.allSettled(
			[...Object.values(queues ?? {}), pluginQueue].map((queue) =>
				queue?.close(),
			),
		);
		await redis?.teardown();
	});

	it("adds a renewal whose period end has colons in its ISO form", async () => {
		const job = await enqueueSubscriptionRenewal(queues, {
			subscription_id: "sub_01a13180-f046-7ed4-968b-28aff8815cfc",
			period_end: "2030-02-01T00:00:00.000Z",
		});
		expect(job.id).toBe(
			"sub-renew-sub_01a13180-f046-7ed4-968b-28aff8815cfc-1896134400",
		);
		expect(await queues.subscription.getJob(job.id!)).toBeDefined();
	});

	it("adds a restored renewal with the event id suffix", async () => {
		const job = await enqueueSubscriptionRenewal(
			queues,
			{
				subscription_id: "sub_01a13180-f046-7ed4-968b-28aff8815cfd",
				period_end: "2030-02-01T00:00:00.000Z",
			},
			{
				jobId:
					"sub-renew-sub_01a13180-f046-7ed4-968b-28aff8815cfd-1896134400-evt_01a13180",
			},
		);
		expect(await queues.subscription.getJob(job.id!)).toBeDefined();
	});

	it.each(["discord", "github", "slack"] as const)(
		"adds a %s benefit delivery job",
		async (pluginId) => {
			const job = await pluginQueue.add(
				"deliver",
				{ benefitGrantId: "bg_1" },
				{ jobId: benefitDeliveryJobId(pluginId, "bg_01a13180-f046") },
			);
			expect(job.id).toBe(`${pluginId}-deliver-bg_01a13180-f046`);
			expect(await pluginQueue.getJob(job.id!)).toBeDefined();
		},
	);

	it("adds a payment status check", async () => {
		const job = await enqueuePaymentStatusCheck(queues, {
			payment_intent_id: "pi_01a13180-f046-7ed4-968b-28aff8815cfc",
			provider: PaymentProviders.DARAJA,
			provider_account_id: "daraja",
			provider_transaction_id: "ws_CO_123",
			attempt: 1,
			max_attempts: 3,
		});
		expect(job.id).toMatch(/^sc-pi_01a13180-f046-7ed4-968b-28aff8815cfc-\d+$/);
		expect(await queues.payment.getJob(job.id!)).toBeDefined();
	});

	it("adds an email", async () => {
		const job = await enqueueEmail(queues, {
			type: "invoice.paid",
			to: "buyer@example.com",
			customer_id: "cus_01a13180-f046-7ed4-968b-28aff8815cfc",
			data: { invoice_id: "in_1", invoice_number: "INV-1", amount_paid: 100 },
		});
		expect(job?.id).not.toContain(":");
	});

	it("adds a test clock advance on its own queue", async () => {
		const job = await enqueueTestClockAdvance(queues, {
			test_clock_id: "clock_01a13180-f046-7ed4-968b-28aff8815cfc",
		});
		expect(await queues.testClock!.getJob(job.id!)).toBeDefined();
		expect(job.opts.attempts).toBe(1);
	});
});
