export type UsageTone = "default" | "warning" | "critical";

export const WARNING_RATIO = 0.8;

/** A zero limit counts as fully used once anything is used. */
export function usageRatio(used: number, limit: number): number {
	if (limit <= 0) return used > 0 ? 1 : 0;
	return used / limit;
}

/** Percent of the limit used, rounded down. */
export function usagePercent(used: number, limit: number): number {
	if (limit <= 0) return used > 0 ? 100 : 0;
	return Math.floor((used * 100) / limit);
}

export function usageTone(ratio: number): UsageTone {
	if (ratio >= 1) return "critical";
	if (ratio >= WARNING_RATIO) return "warning";
	return "default";
}
