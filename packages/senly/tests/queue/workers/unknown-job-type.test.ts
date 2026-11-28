import { subscribeToLogs } from "@senly/logger";
import type { Job } from "bullmq";
import { describe, expect, test, vi } from "vitest";

import { isUnrecoverableError } from "@/core/queue/bullmq";
import {
	failUnknownJob,
	logWorkerJobFailure,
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

const unknownJob = (attemptsStarted = 1) => ({
	queueName: "senly-subscription",
	id: "job_7",
	name: "mystery",
	attemptsStarted,
	moveToDelayed: vi.fn<Job["moveToDelayed"]>(async () => {}),
});

describe("unknown worker job type", () => {
	test("fails the job immediately and logs at error", async () => {
		const logged: Array<{ level: string; serialized: string }> = [];
		const unsubscribe = subscribeToLogs((entry) => {
			logged.push({
				level: String(entry.level ?? ""),
				serialized: JSON.stringify(entry),
			});
		});
		const job = unknownJob(1);

		try {
			const error = await dispatcher
				.fail(job, "tok", { type: "mystery_sweep" })
				.catch((caught: Error) => caught);

			expect(isUnrecoverableError(error)).toBe(true);
			expect(error).toHaveProperty(
				"message",
				"Unknown senly-subscription job type: mystery_sweep",
			);
			expect(job.moveToDelayed).not.toHaveBeenCalled();
			logWorkerJobFailure(
				"subscription",
				{ id: job.id, attemptsMade: 1 },
				error,
			);
			const errors = logged.filter((entry) => entry.level === "error");
			expect(errors).toHaveLength(1);
			expect(errors[0]?.serialized).toContain(
				"Unknown senly-subscription job type: mystery_sweep",
			);
			expect(errors[0]?.serialized).toContain("job_7");
		} finally {
			unsubscribe();
		}
	});
});
