/**
 * Refactor notes:
 * - Collapsed the duration helper to a single expression.
 * - Kept behavior unchanged.
 */
export const getDurationMs = (startedAt: number): number =>
	Math.max(0, Date.now() - startedAt);
