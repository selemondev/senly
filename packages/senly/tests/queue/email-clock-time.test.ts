import { describe, expect, test, vi } from "vitest";

import { fixedClock, runWithClock } from "@/core/context/clock";
import { enqueueEmail } from "@/core/queue/queues/jobs";
import type {
	EmailJobData,
	InternalQueues,
} from "@/core/types/queues.interface";

const job: EmailJobData = {
	type: "subscription.trial_ending",
	to: "mama@example.test",
	customer_id: "cus_1",
	data: {
		subscription_id: "sub_1",
		trial_end: 1_792_886_400,
		time_zone: "Africa/Nairobi",
	},
};

const queuesWith = () => {
	const add = vi.fn().mockResolvedValue({});
	// SAFETY: enqueueEmail reads only queues.email.add.
	return { add, queues: { email: { add } } as unknown as InternalQueues };
};

describe("enqueueEmail clock time", () => {
	test("stamps the test clock time on an email queued for a clock", async () => {
		const { add, queues } = queuesWith();

		await runWithClock(
			fixedClock("clock_1", new Date("2026-10-13T09:00:00Z")),
			() => enqueueEmail(queues, job),
		);

		expect(add.mock.calls[0]?.[1]).toEqual({
			...job,
			clock_time: Date.parse("2026-10-13T09:00:00Z") / 1000,
		});
	});

	test("leaves the job as it is off a test clock", async () => {
		const { add, queues } = queuesWith();

		await enqueueEmail(queues, job);

		expect(add.mock.calls[0]?.[1]).toEqual(job);
	});
});
