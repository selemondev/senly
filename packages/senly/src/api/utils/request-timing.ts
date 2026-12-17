import { realClock } from "@/core/context/clock";

export const getDurationMs = (startedAt: number): number =>
	Math.max(0, realClock.now().getTime() - startedAt);
