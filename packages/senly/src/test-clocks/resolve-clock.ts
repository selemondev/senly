import { type Clock, fixedClock, realClock } from "@/core/context/clock";
import type { InternalAdapter } from "@/core/types/context";

export const resolveRowClock = async (
	internalAdapter: InternalAdapter,
	testClockId: string | null,
): Promise<Clock> => {
	if (!testClockId) return realClock;
	const clock = await internalAdapter.findTestClockById(testClockId);
	return clock
		? fixedClock(clock.id, new Date(clock.frozen_time * 1000))
		: realClock;
};
