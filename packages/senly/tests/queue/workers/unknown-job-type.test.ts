import type { Job } from "bullmq";
import { describe, expect, test, vi } from "vitest";

import { isUnrecoverableError } from "@/core/queue/bullmq";
import {
	failUnknownJob,
	UNKNOWN_JOB_DELAY_MS,
} from "@/core/queue/workers/worker.config";

interface UnknownJobDispatcher {
	fail(
		job: Pick<
			Job,
			"queueName" | "id" | "name" | "attemptsStarted" | "moveToDelayed"
		>,
		token: string | undefined,
		data: { type: string },
	): Promise<never>;
}

const dispatcher: UnknownJobDispatcher = { fail: failUnknownJob };

const unknownJob = (attemptsStarted: number) => ({
	queueName: "senly-subscription",
	id: "job_7",
	name: "mystery",
	attemptsStarted,
	moveToDelayed: vi.fn<Job["moveToDelayed"]>(async () => {}),
});

describe("unknown worker job type", () => {
	test("delays the job by a minute while attempts remain", async () => {
		const job = unknownJob(3);
		const before = Date.now();

		const error = await dispatcher
			.fail(job, "tok", { type: "mystery_sweep" })
			.catch((caught: Error) => caught);

		expect(isUnrecoverableError(error)).toBe(false);
		const [delayedUntil, token] = job.moveToDelayed.mock.calls[0] ?? [];
		expect(token).toBe("tok");
		expect(delayedUntil).toBeGreaterThanOrEqual(before + UNKNOWN_JOB_DELAY_MS);
	});

	test("fails the job without retry after ten delays", async () => {
		const job = unknownJob(11);

		const error = await dispatcher
			.fail(job, "tok", { type: "mystery_sweep" })
			.catch((caught: Error) => caught);

		expect(isUnrecoverableError(error)).toBe(true);
		expect(error).toHaveProperty(
			"message",
			"Unknown senly-subscription job type: mystery_sweep",
		);
		expect(job.moveToDelayed).not.toHaveBeenCalled();
	});
});
