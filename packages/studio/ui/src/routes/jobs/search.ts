import * as z from "zod";

import { jobListStateSchema } from "../../../../src/lanes/jobs/contract";
import type { RunListQueryInput } from "../../../../src/lanes/jobs/contract";

const instant = z
	.string()
	.refine((value) => !Number.isNaN(Date.parse(value)))
	.optional()
	.catch(undefined);

/** Every field heals with `.catch`, so a hand-edited URL falls back to the unfiltered feed. */
export const jobRunsSearchSchema = z.object({
	queue: z.string().min(1).optional().catch(undefined),
	state: jobListStateSchema.optional().catch(undefined),
	q: z.string().trim().min(1).max(500).optional().catch(undefined),
	from: instant,
	to: instant,
});

export type JobRunsSearch = z.infer<typeof jobRunsSearchSchema>;

export const initialJobRunsSearch: JobRunsSearch = {};

export const runQueryFromSearch = (
	search: JobRunsSearch,
): Omit<RunListQueryInput, "cursor"> => ({
	queue: search.queue,
	state: search.state,
	search: search.q,
	from: search.from,
	to: search.to,
});

export const JOB_DETAIL_TABS = [
	"payload",
	"output",
	"error",
	"attempts",
	"timeline",
	"logs",
] as const;
export type JobDetailTab = (typeof JOB_DETAIL_TABS)[number];

export const jobDetailSearchSchema = z.object({
	tab: z.enum(JOB_DETAIL_TABS).optional().catch(undefined),
});

export const JOB_SCHEDULER_TABS = ["repeatable", "delayed"] as const;
export type JobSchedulerTab = (typeof JOB_SCHEDULER_TABS)[number];

export const jobSchedulersSearchSchema = z.object({
	tab: z.enum(JOB_SCHEDULER_TABS).optional().catch(undefined),
});
