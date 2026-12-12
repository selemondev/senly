import { expect, test, vi } from "vitest";

import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import type { PaymentContext } from "@/core/types/context";
import { partialFake } from "@/test-support/partial-fake";

test("a failed webhook lookup does not suppress independent work after commit", async () => {
	const context = partialFake<PaymentContext>({
		internalAdapter: {
			findWebhookDeliveriesByEvent: async () => {
				throw new Error("lookup failed");
			},
		},
	});
	const task = vi.fn(async () => {
		throw new Error("task failed");
	});
	await runPostCommitEffects({ context }, { event: { id: "evt_1" }, task });
	expect(task).toHaveBeenCalledTimes(1);
});
