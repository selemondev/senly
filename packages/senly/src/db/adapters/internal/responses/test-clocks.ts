import type { SimulatedResult } from "@/core/db/adapters/internal/adapter-types";
import { addPrefix, toUnix } from "@/core/db/utils";
import type {
	TestClockFailure,
	TestClockOutcome,
	TestClockResponse,
} from "@/core/types/context";
import type { DbTestClock } from "@/core/types/db/schema/db";

export const outcomeQueueOf = (clock: DbTestClock) => {
	// SAFETY: test_clocks.outcome_queue is written only as a JSON array of TestClockOutcome entries.
	return clock.outcome_queue as TestClockOutcome[];
};

export const simulatedResultsOf = (clock: DbTestClock | null) => {
	// SAFETY: test_clocks.simulated_results is written only as a map of SimulatedResult entries.
	return (clock?.simulated_results ?? {}) as Record<string, SimulatedResult>;
};

export const testClockResponse = (result: DbTestClock): TestClockResponse => ({
	id: addPrefix("test_clocks", result.id),
	object: "test_clock",
	name: result.name,
	frozen_time: Math.floor(result.frozen_time.getTime() / 1000),
	status: result.status,
	advance_target: toUnix(result.advance_target),
	// SAFETY: written only by transitionTestClock with a TestClockFailure or null.
	failure: (result.failure as TestClockFailure | null) ?? null,
	outcome_queue: outcomeQueueOf(result),
	created_at: Math.floor(result.created_at.getTime() / 1000),
	updated_at: Math.floor(result.updated_at.getTime() / 1000),
});
