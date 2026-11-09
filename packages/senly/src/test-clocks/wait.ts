import { setTimeout as sleep } from "node:timers/promises";

import {
	SenlyError,
	TestClockAdvanceFailedError,
	TestClockNotFoundError,
} from "@senly/errors";

import { runWithAdapter } from "@/core/context";
import type { PaymentContext, TestClockResponse } from "@/core/types/context";

const ADVANCE_POLL_INTERVAL_MS = 100;

const advanceFailedError = (clock: TestClockResponse) => {
	const context = clock.failure?.context ?? {};
	// SAFETY: the advance job stores TestClockAdvanceFailedError's own context as `failure.context`.
	const stored = context as {
		failed_at?: number;
		event?: { type: string; id: string };
		cause?: { code: string; message: string };
	};
	return new TestClockAdvanceFailedError({
		testClockId: clock.id,
		failedAt: stored.failed_at ?? clock.frozen_time,
		event: stored.event ?? { type: "unknown", id: "" },
		cause: stored.cause ?? {
			code: clock.failure?.code ?? "UNKNOWN",
			message: clock.failure?.message ?? "",
		},
	});
};

export const waitForTestClockAdvance = async (
	ctx: PaymentContext,
	id: string,
	timeoutMs: number,
): Promise<TestClockResponse> => {
	const deadline = performance.now() + timeoutMs;
	for (;;) {
		const clock = await runWithAdapter(ctx.adapter, () =>
			ctx.internalAdapter.findTestClockById(id),
		);
		if (!clock) throw new TestClockNotFoundError(id);
		if (clock.status === "READY") return clock;
		if (clock.status === "FAILED") throw advanceFailedError(clock);
		if (performance.now() >= deadline) {
			throw new SenlyError(
				`Test clock ${id} was still advancing after ${timeoutMs} ms. Check that the worker is running, or pass a larger timeoutMs.`,
			);
		}
		await sleep(ADVANCE_POLL_INTERVAL_MS);
	}
};
