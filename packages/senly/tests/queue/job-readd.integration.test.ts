import type { Job, JobsOptions, Queue } from "bullmq";
import { Worker } from "bullmq";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
	enqueueInvoiceAutoCharge,
	enqueueInvoiceFinalize,
	enqueueInvoiceVoid,
	enqueueAttemptCheckJob,
	enqueueRefundCheckJob,
	enqueueSubscriptionCancel,
	enqueueSubscriptionPause,
	enqueueSubscriptionRenewal,
	enqueueSubscriptionResume,
	enqueueSubscriptionTrialEnd,
	enqueueWebhookReconciliation,
} from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

type Enqueue = (
	queues: InternalQueues,
	key: string,
	opts?: JobsOptions,
) => Promise<Job | undefined>;

const cases: ReadonlyArray<[string, keyof InternalQueues, Enqueue]> = [
	[
		"webhook reconciliation",
		"webhook",
		(queues, _key, opts) => enqueueWebhookReconciliation(queues, opts),
	],
	[
		"payment callback check",
		"payment",
		(queues, key, opts) =>
			enqueueAttemptCheckJob(
				queues,
				{ attempt_id: `pat_${key}`, network: "mpesa" },
				opts,
			),
	],
	[
		"refund result check",
		"payment",
		(queues, key, opts) =>
			enqueueRefundCheckJob(
				queues,
				{ refund_id: `re_${key}`, attempt: 0 },
				opts,
			),
	],
	[
		"invoice finalize",
		"invoice",
		(queues, key, opts) =>
			enqueueInvoiceFinalize(queues, { invoice_id: `in_${key}` }, opts),
	],
	[
		"invoice auto charge",
		"invoice",
		(queues, key, opts) =>
			enqueueInvoiceAutoCharge(queues, { invoice_id: `in_${key}` }, opts),
	],
	[
		"invoice void",
		"invoice",
		(queues, key, opts) =>
			enqueueInvoiceVoid(queues, { invoice_id: `in_${key}` }, opts),
	],
	[
		"subscription renewal",
		"subscription",
		(queues, key, opts) =>
			enqueueSubscriptionRenewal(
				queues,
				{
					subscription_id: `sub_${key}`,
					period_end: "2030-02-01T00:00:00.000Z",
				},
				opts,
			),
	],
	[
		"subscription trial end",
		"subscription",
		(queues, key, opts) =>
			enqueueSubscriptionTrialEnd(
				queues,
				{ subscription_id: `sub_${key}` },
				opts,
			),
	],
	[
		"subscription cancel",
		"subscription",
		(queues, key, opts) =>
			enqueueSubscriptionCancel(
				queues,
				{
					subscription_id: `sub_${key}`,
					reason: "requested",
					cancel_at_period_end: false,
				},
				opts,
			),
	],
	[
		"subscription pause",
		"subscription",
		(queues, key, opts) =>
			enqueueSubscriptionPause(queues, { subscription_id: `sub_${key}` }, opts),
	],
	[
		"subscription resume",
		"subscription",
		(queues, key, opts) =>
			enqueueSubscriptionResume(
				queues,
				{ subscription_id: `sub_${key}` },
				opts,
			),
	],
];

const skip = redisUnavailableReason();

const uniquePrefix = (label: string) =>
	`test-readd-${label}-${Math.trunc(process.hrtime()[1]).toString(36)}`;

describe.skipIf(skip !== null)("re-adding a job (real Redis + BullMQ)", () => {
	let redis: TestRedis;
	let failing: InternalQueues;
	let idle: InternalQueues;
	const workers: Worker[] = [];
	const executions = new Map<string, number>();

	const stateOf = (queue: Queue, id: string | undefined) =>
		queue.getJobState(id ?? "");

	beforeAll(async () => {
		redis = await createTestRedis();
		failing = createQueues({
			connection: redis.connection,
			prefix: uniquePrefix("failing"),
		});
		idle = createQueues({
			connection: redis.connection,
			prefix: uniquePrefix("idle"),
		});
		for (const queue of [
			failing.webhook,
			failing.payment,
			failing.invoice,
			failing.subscription,
		]) {
			workers.push(
				new Worker(
					queue.name,
					async (job: Job): Promise<void> => {
						const key = queue.name + "/" + job.id;
						executions.set(key, (executions.get(key) ?? 0) + 1);
						throw new Error("handler failed");
					},
					{ connection: redis.connection },
				),
			);
		}
	}, 60_000);

	afterAll(async () => {
		await Promise.allSettled(workers.map((worker) => worker.close()));
		await Promise.allSettled(
			[...Object.values(failing ?? {}), ...Object.values(idle ?? {})].map(
				(queue) => queue?.close(),
			),
		);
		await redis?.teardown();
	});

	it.each(cases)(
		"runs a %s added again after its first job failed for good",
		async (label, queueKey, enqueue) => {
			const queue = failing[queueKey]!;
			const key = label.replaceAll(" ", "_");

			const first = await enqueue(failing, key, { attempts: 1 });
			await vi.waitFor(
				async () => expect(await stateOf(queue, first?.id)).toBe("failed"),
				{ timeout: 10_000 },
			);

			const again = await enqueue(failing, key, { attempts: 1 });

			if (queueKey === "payment") expect(again?.id).toBe(first?.id);
			else expect(again?.id).not.toBe(first?.id);
			await vi.waitFor(
				async () => {
					expect(await stateOf(queue, again?.id)).toBe("failed");
					expect(executions.get(queue.name + "/" + again?.id)).toBe(
						queueKey === "payment" ? 2 : 1,
					);
				},
				{ timeout: 10_000 },
			);
		},
	);

	it.each(cases)(
		"keeps one queued %s when it is added twice at once",
		async (label, queueKey, enqueue) => {
			const queue = idle[queueKey]!;
			const key = `${label.replaceAll(" ", "_")}_concurrent`;

			const jobs = await Promise.all([enqueue(idle, key), enqueue(idle, key)]);

			expect(jobs[0]?.id).toBe(jobs[1]?.id);
			const counts = await queue.getJobCounts(
				"waiting",
				"prioritized",
				"delayed",
			);
			const { waiting = 0, prioritized = 0, delayed = 0 } = counts;
			expect(waiting + prioritized + delayed).toBe(1);
			await queue.obliterate({ force: true });
		},
	);
});
