export type UsageTone = "default" | "warning" | "critical";

export const WARNING_RATIO = 0.8;

/** A zero limit counts as fully used once anything is used. */
export function usageRatio(used: number, limit: number): number {
	if (limit <= 0) return used > 0 ? 1 : 0;
	return used / limit;
}

/** Rounded down, so a meter never reads 80% or 100% before it crosses that threshold. */
export function usagePercent(used: number, limit: number): number {
	// Scale before dividing: 0.29 * 100 is 28.999…, which would floor to 28.
	if (limit <= 0) return used > 0 ? 100 : 0;
	return Math.floor((used * 100) / limit);
}

export function usageTone(ratio: number): UsageTone {
	if (ratio >= 1) return "critical";
	if (ratio >= WARNING_RATIO) return "warning";
	return "default";
}
