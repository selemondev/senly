import type { JobsErrorCode } from "../../../src/lanes/jobs/contract";
import type { LaneCopy } from "./domain-errors";
import { JobsLaneError } from "./jobs-client";

const JOBS_LANE_COPY: Record<JobsErrorCode, LaneCopy> = {
	jobs_unavailable: {
		title: "No job queues",
		body: "This app runs without job queues.",
	},
	unknown_queue: {
		title: "No such queue",
		body: "This app has no queue with that name.",
	},
	unknown_job: {
		title: "No such job",
		body: "The queue holds no job with that id.",
	},
	unknown_scheduler: {
		title: "No such scheduler",
		body: "The queue has no scheduler with that key.",
	},
	unknown_route: {
		title: "Unknown jobs request",
		body: "The app's Senly version does not serve this jobs request.",
	},
	method_not_allowed: {
		title: "Unsupported jobs action",
		body: "The app's Senly version does not accept this jobs action.",
	},
	invalid_query: {
		title: "Those filters do not work",
		body: "One of the run filters is not a value the jobs list accepts.",
	},
	invalid_input: {
		title: "The job was refused",
		body: "One of the fields is not a value the queue accepts.",
	},
	read_only: {
		title: "Studio is read-only",
		body: "Studio reads jobs but refuses every change while it runs read-only.",
	},
	job_state_conflict: {
		title: "The job changed state",
		body: "The job moved to another state first, and the page now shows where it stands.",
	},
	read_failed: {
		title: "Jobs could not be read",
		body: "The app's job queues did not answer. Retry once the app is running again.",
	},
	write_failed: {
		title: "The action did not go through",
		body: "The queue refused this action and nothing changed.",
	},
};

/** These codes show the lane's message, which names the field at fault. */
const LANE_MESSAGE_CODES: Partial<Record<JobsErrorCode, true>> = {
	invalid_query: true,
	invalid_input: true,
};

export const explainJobsError = (error: JobsLaneError): LaneCopy => {
	const copy = JOBS_LANE_COPY[error.code];
	return LANE_MESSAGE_CODES[error.code] === true && error.message !== ""
		? { title: copy.title, body: error.message }
		: copy;
};

/** The job moved on or vanished under the page, so the page reloads it instead of offering a doomed action. */
const STALE_JOB_CODES: Partial<Record<JobsErrorCode, true>> = {
	unknown_job: true,
	job_state_conflict: true,
};

export const isStaleJobWrite = (error: Error): boolean =>
	error instanceof JobsLaneError && STALE_JOB_CODES[error.code] === true;
