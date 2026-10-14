import type { ReactElement } from "react";

import type { JobState } from "../../../../src/lanes/jobs/contract";
import { StatusBadge } from "../../components/status-badge";
import type { StatusTone } from "../../lib/domain-format";

/** Running and scheduled states read blue, a paused job amber; queued states stay neutral so colour keeps meaning. */
const JOB_STATES: Record<JobState, { label: string; tone: StatusTone }> = {
	active: { label: "Active", tone: "info" },
	waiting: { label: "Waiting", tone: "neutral" },
	"waiting-children": { label: "Waiting on children", tone: "neutral" },
	prioritized: { label: "Prioritized", tone: "neutral" },
	delayed: { label: "Delayed", tone: "info" },
	paused: { label: "Paused", tone: "warning" },
	completed: { label: "Completed", tone: "positive" },
	failed: { label: "Failed", tone: "negative" },
	unknown: { label: "Unknown", tone: "neutral" },
};

export const jobStateLabel = (state: JobState): string =>
	JOB_STATES[state].label;

export const JobStateBadge = ({
	state,
	title,
}: {
	state: JobState;
	title?: string | undefined;
}): ReactElement => (
	<StatusBadge tone={JOB_STATES[state].tone} title={title}>
		{JOB_STATES[state].label}
	</StatusBadge>
);
