import { describe, expect, it } from "vitest";

import { jobActionRefusal } from "../src/lanes/jobs/contract";
import type {
	JobLike,
	JobsQueue,
	QueueLike,
} from "../src/lanes/jobs/queue-like";
import {
	bulkJobs,
	promoteJob,
	removeJob,
	retryJob,
} from "../src/lanes/jobs/write";

const QUEUE = "senly-payment-process";

const job = (state: string, repeatJobKey: string | null = null) => ({
	id: "pay-1",
	state,
	repeatJobKey,
});

describe("jobActionRefusal", () => {
	it("allows retry only for failed jobs", () => {
		expect(jobActionRefusal("retry", job("failed"))).toBeNull();
		expect(jobActionRefusal("retry", job("completed"))).toBe(
			"Job pay-1 is completed; only failed jobs can be retried.",
		);
	});

	it("allows run now only for delayed jobs", () => {
		expect(jobActionRefusal("promote", job("delayed"))).toBeNull();
		expect(jobActionRefusal("promote", job("waiting"))).toBe(
			"Job pay-1 is waiting; only delayed jobs can be run now.",
		);
	});

	it("refuses to remove a running job or a scheduler's next run", () => {
		expect(jobActionRefusal("remove", job("active"))).toBe(
			"Job pay-1 is running; it can be removed once it finishes.",
		);
		expect(
			jobActionRefusal("remove", job("delayed", "payment-status-poll")),
		).toBe(
			"Job pay-1 is the next run of scheduler payment-status-poll; remove the scheduler in the app instead.",
		);
	});

	it("allows removing every other job", () => {
		for (const state of [
			"waiting",
			"waiting-children",
			"prioritized",
			"paused",
			"completed",
			"failed",
			"unknown",
		]) {
			expect(jobActionRefusal("remove", job(state))).toBeNull();
		}
		expect(jobActionRefusal("remove", job("delayed"))).toBeNull();
		expect(
			jobActionRefusal("remove", job("completed", "payment-status-poll")),
		).toBeNull();
	});
});

describe("job writes refuse what jobActionRefusal refuses", () => {
	const lane = (state: string, repeatJobKey?: string) => {
		const calls: string[] = [];
		const record = (name: string) => (): Promise<void> => {
			calls.push(name);
			return Promise.resolve();
		};
		const stored: JobLike = {
			id: "pay-1",
			name: "payment:initiate",
			data: null,
			opts: {},
			progress: 0,
			attemptsMade: 1,
			timestamp: 0,
			stacktrace: null,
			returnvalue: null,
			getState: () => Promise.resolve(state),
			retry: record("retry"),
			promote: record("promote"),
			remove: record("remove"),
		};
		if (repeatJobKey !== undefined) stored.repeatJobKey = repeatJobKey;
		const unused = (): Promise<never> =>
			Promise.reject(new Error("not used by this test"));
		const queue: QueueLike = {
			name: QUEUE,
			getBackend: () => ({
				get client() {
					return unused();
				},
			}),
			toKey: (type) => `bull:${QUEUE}:${type}`,
			getJob: (id) => Promise.resolve(id === stored.id ? stored : undefined),
			getJobs: unused,
			getJobCounts: unused,
			isPaused: unused,
			getWorkersCount: unused,
			getJobLogs: unused,
			getJobSchedulers: unused,
			pause: unused,
			resume: unused,
			clean: unused,
			add: unused,
		};
		const queues: JobsQueue[] = [{ key: "payment", queue }];
		return { queues, calls };
	};
	const ref = { queue: QUEUE, id: "pay-1" };

	it("refuses with the rule's wording and leaves the job alone", async () => {
		const running = lane("active");
		await expect(removeJob(running.queues, ref)).rejects.toMatchObject({
			code: "job_state_conflict",
			message: jobActionRefusal("remove", job("active")),
		});
		const scheduled = lane("delayed", "payment-status-poll");
		await expect(removeJob(scheduled.queues, ref)).rejects.toMatchObject({
			code: "job_state_conflict",
			message: jobActionRefusal(
				"remove",
				job("delayed", "payment-status-poll"),
			),
		});
		const completed = lane("completed");
		await expect(retryJob(completed.queues, ref)).rejects.toMatchObject({
			code: "job_state_conflict",
			message: jobActionRefusal("retry", job("completed")),
		});
		await expect(promoteJob(completed.queues, ref)).rejects.toMatchObject({
			code: "job_state_conflict",
			message: jobActionRefusal("promote", job("completed")),
		});
		expect([...running.calls, ...scheduled.calls, ...completed.calls]).toEqual(
			[],
		);
	});

	it("runs the action the rule allows", async () => {
		const failed = lane("failed");
		await retryJob(failed.queues, ref);
		const delayed = lane("delayed");
		await promoteJob(delayed.queues, ref);
		await removeJob(delayed.queues, ref);
		expect([...failed.calls, ...delayed.calls]).toEqual([
			"retry",
			"promote",
			"remove",
		]);
	});

	it("reports a refused bulk remove per job", async () => {
		const running = lane("active");
		expect(
			await bulkJobs(running.queues, { action: "remove", jobs: [ref] }),
		).toEqual({
			succeeded: 0,
			failed: [
				{
					queue: QUEUE,
					id: "pay-1",
					message: jobActionRefusal("remove", job("active")),
				},
			],
		});
	});
});
