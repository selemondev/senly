import type { JobListState } from "../../../../src/lanes/jobs/contract";

export type ActivitySeries = "completed" | "failed";

export const OUTCOME_SERIES = {
	completed: { label: "Completed", color: "var(--senly-color-success)" },
	failed: { label: "Failed", color: "var(--senly-color-destructive)" },
} as const;

export const activitySeries = (
	state?: JobListState,
): readonly ActivitySeries[] =>
	state === "completed" || state === "failed"
		? [state]
		: ["completed", "failed"];
