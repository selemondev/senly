import { afterEach, describe, expect, test, vi } from "vitest";

import {
	handleAttemptCheck,
	handleAttemptSend,
} from "@/core/queue/workers/neutral-payment-jobs";
import type { InternalQueues } from "@/core/types/queues.interface";
import { partialFake } from "@/test-support/partial-fake";

import { ack, promptJob } from "./configured-prompt";

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("configured prompt recovery", () => {
	test("a second delivery while the first prompt is in flight does not send twice", async () => {
		const started = Promise.withResolvers<void>();
		const release = Promise.withResolvers<Response>();
		const { pushes, send, attempt } = await promptJob({
			push: () => {
				started.resolve();
				return release.promise;
			},
		});
		const first = send();
		await started.promise;
		expect(attempt.sent_at).toBeInstanceOf(Date);
		expect(attempt.next_check_at).toBeInstanceOf(Date);
		expect((await send()).status).toBe("already_sent");
		release.resolve(Response.json(ack));
		await first;
		expect(pushes).toHaveLength(1);
		expect(attempt).toMatchObject({
			status: "PENDING",
			provider_reference: "checkout-1",
		});
	});

	test("the saved prompt remains queryable when the check queue fails", async () => {
		const { job, deps, send, check, pushes, queries, attempt } =
			await promptJob();
		const queues = partialFake<InternalQueues>({
			payment: {
				add: async () => {
					throw new Error("queue offline");
				},
			},
		});
		await expect(handleAttemptSend(job, { ...deps, queues })).rejects.toThrow(
			"queue offline",
		);
		expect(attempt.status).toBe("PENDING");
		expect(attempt.next_check_at).toBeInstanceOf(Date);
		await send();
		await check();
		expect(pushes).toHaveLength(1);
		expect(queries).toEqual(["checkout-1"]);
	});

	test("a stale check cannot swap the provider reference on an accepted prompt", async () => {
		const { job, deps, send, attempt, queries } = await promptJob();
		await send();
		await handleAttemptCheck(
			{ ...job, provider_reference: "previous-prompt" },
			deps,
		);
		expect(queries).toEqual(["checkout-1"]);
		expect(attempt.provider_reference).toBe("checkout-1");
	});
});
