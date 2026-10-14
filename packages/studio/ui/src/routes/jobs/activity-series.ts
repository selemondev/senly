import type { JobListState } from "../../../../src/lanes/jobs/contract";

export type ActivitySeries = "completed" | "failed";

/** One palette for job outcomes in every jobs chart: status tokens, never the brand orange. */
export const OUTCOME_SERIES = {
	completed: { label: "Completed", color: "var(--senly-color-success)" },
	failed: { label: "Failed", color: "var(--senly-color-destructive)" },
} as const;

/** The activity series a state filter keeps: completed or failed narrows to that one, any other state shows both. */
export const activitySeries = (
	state?: JobListState,
): readonly ActivitySeries[] =>
	state === "completed" || state === "failed"
		? [state]
		: ["completed", "failed"];
