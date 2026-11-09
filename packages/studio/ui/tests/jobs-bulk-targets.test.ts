import { describe, expect, it } from "vitest";

import { bulkTargets } from "../src/routes/jobs/bulk-bar";
import type { BulkJob } from "../src/routes/jobs/bulk-bar";

const QUEUE = "senly-payment-process";

const job = (
	id: string,
	state: BulkJob["state"],
	repeatJobKey: string | null = null,
): BulkJob => ({ queue: QUEUE, id, state, repeatJobKey });

describe("bulkTargets", () => {
	it("keeps only the jobs each action accepts", () => {
		const failed = job("f", "failed");
		const delayed = job("d", "delayed");
		const schedulerRun = job("s", "delayed", "payment-status-poll");
		const running = job("a", "active");
		const completed = job("c", "completed");
		expect(
			bulkTargets([failed, delayed, schedulerRun, running, completed]),
		).toEqual({
			retry: [failed],
			promote: [delayed, schedulerRun],
			remove: [failed, delayed, completed],
		});
	});

	it("leaves nothing to remove when every selected job is running or a scheduler's next run", () => {
		expect(
			bulkTargets([
				job("a", "active"),
				job("s", "delayed", "payment-status-poll"),
			]).remove,
		).toEqual([]);
	});
});
