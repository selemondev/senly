export type UsageTone = "default" | "warning" | "critical";

/** Share of a limit at which usage turns amber; it turns red at the limit. */
export const WARNING_RATIO = 0.8;

/** A zero limit counts as fully used once anything is used. */
export function usageRatio(used: number, limit: number): number {
	if (limit <= 0) return used > 0 ? 1 : 0;
	return used / limit;
}

/** The whole percentage shown next to a meter. */
export function usagePercent(used: number, limit: number): number {
	return Math.round(usageRatio(used, limit) * 100);
}

export function usageTone(ratio: number): UsageTone {
	if (ratio >= 1) return "critical";
	if (ratio >= WARNING_RATIO) return "warning";
	return "default";
}
