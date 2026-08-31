export const getDurationMs = (startedAt: number): number =>
	Math.max(0, Date.now() - startedAt);
