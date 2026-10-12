import type { EventsEnum } from "@senly/shared";

import { emitEvent } from "@/core/api/utils/emit-events";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import type {
	InternalAdapter,
	PaymentContext,
	TestClockResponse,
	TestClockStatus,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";

type SettledEvent = EventsEnum.TEST_CLOCK_READY | EventsEnum.TEST_CLOCK_FAILED;

/** Leaves `ADVANCING` and records the matching webhook event in the same transaction; null when the CAS lost. */
export const settleTestClock = async (
	deps: {
		context: PaymentContext;
		adapter: DBAdapter;
		internalAdapter: InternalAdapter;
		apiVersion: string;
	},
	testClockId: string,
	type: SettledEvent,
	patch: Parameters<InternalAdapter["transitionTestClock"]>[2] & {
		status: Exclude<TestClockStatus, "ADVANCING">;
	},
): Promise<TestClockResponse | null> => {
	const { result, event } = await atomicStateChange(
		deps.adapter,
		deps.internalAdapter,
		{
			execute: () =>
				deps.internalAdapter.transitionTestClock(
					testClockId,
					["ADVANCING"],
					patch,
				),
			event: (clock) =>
				clock
					? {
							type,
							data: clock,
							object_type: "test_clock",
							object_id: clock.id,
							api_version: deps.apiVersion,
							request_id: `job:test_clock_advance:${clock.id}`,
							idempotency_key: generateEventIdempotencyKey(
								type,
								`${clock.id}:${clock.updated_at}`,
							),
						}
					: null,
		},
	);
	if (!result) return null;
	await runPostCommitEffects(
		{ context: deps.context },
		{
			event,
			scope: type,
			task: async () => {
				emitEvent(deps.context, { type, data: result });
			},
		},
	);
	return result;
};
