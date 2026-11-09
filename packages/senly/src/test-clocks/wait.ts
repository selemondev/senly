import { setTimeout as sleep } from "node:timers/promises";

import {
	TestClockAdvanceFailedError,
	TestClockNotFoundError,
	TestClockWaitTimeoutError,
} from "@senly/errors";
import { TestClockStatus } from "@senly/shared";

import { runWithAdapter } from "@/core/context";
import type { PaymentContext, TestClockResponse } from "@/core/types/context";

import { failLostTestClockAdvance } from "./advance";

const ADVANCE_POLL_INTERVAL_MS = 100;
const LOST_CHECK_INTERVAL_MS = 5_000;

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
	let nextLostCheck = 0;
	for (;;) {
		const clock = await runWithAdapter(ctx.adapter, async () => {
			const found = await ctx.internalAdapter.findTestClockById(id);
			if (!found || performance.now() < nextLostCheck) return found;
			nextLostCheck = performance.now() + LOST_CHECK_INTERVAL_MS;
			return failLostTestClockAdvance(ctx, found);
		});
		if (!clock) throw new TestClockNotFoundError(id);
		if (clock.status === TestClockStatus.READY) return clock;
		if (clock.status === TestClockStatus.FAILED) {
			throw advanceFailedError(clock);
		}
		if (performance.now() >= deadline) {
			throw new TestClockWaitTimeoutError({ testClockId: clock.id, timeoutMs });
		}
		await sleep(ADVANCE_POLL_INTERVAL_MS);
	}
};
