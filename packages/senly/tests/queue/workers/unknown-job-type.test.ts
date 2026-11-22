import type { Job } from "bullmq";
import { UnrecoverableError } from "bullmq";
import { describe, expect, test, vi } from "vitest";

import type { PublicLogger } from "@/core/logger";
import { failUnknownJob } from "@/core/queue/workers/worker.config";

interface UnknownJobDispatcher {
	fail(
		logger: Pick<PublicLogger, "error">,
		job: Pick<Job, "queueName" | "id" | "name">,
		data: { type: string },
	): never;
}

const dispatcher: UnknownJobDispatcher = { fail: failUnknownJob };

describe("unknown worker job type", () => {
	test("fails the job without retry and logs the job at error", () => {
		const error = vi.fn<PublicLogger["error"]>();

		expect(() =>
			dispatcher.fail(
				{ error },
				{ queueName: "senly-subscription", id: "job_7", name: "mystery" },
				{ type: "mystery_sweep" },
			),
		).toThrow(
			new UnrecoverableError(
				"Unknown senly-subscription job type: mystery_sweep",
			),
		);
		const [thrown] = error.mock.calls[0] ?? [];
		expect(thrown).toBeInstanceOf(UnrecoverableError);
		expect(error).toHaveBeenCalledWith(thrown, {
			details: {
				queue: "senly-subscription",
				jobId: "job_7",
				jobName: "mystery",
				jobType: "mystery_sweep",
			},
		});
	});
});
