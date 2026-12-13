import { Button } from "@senly/ui/react/button";
import { toast } from "@senly/ui/react/toast";
import { Link } from "@tanstack/react-router";
import { Play, RotateCcw } from "lucide-react";
import type { ReactElement } from "react";

import { jobActionRefusal } from "../../../../src/lanes/jobs/contract";
import type { RunRow } from "../../../../src/lanes/jobs/contract";
import { EmptyCell } from "../../components/cells";
import { shortId } from "../../lib/domain-format";
import { usePromoteJob, useRetryJob } from "../../lib/jobs-queries";
import { useConnection } from "../../shell/connection";
import { relatedRecords } from "./related-records";
import { jobStateLabel } from "./state-badge";

export const RunRelatedCell = ({ run }: { run: RunRow }): ReactElement => {
	const [first, ...others] = relatedRecords(run.data);
	if (first === undefined) return <EmptyCell />;
	return (
		<span className="domain-time">
			<Link
				to={first.to}
				params={{ id: first.id }}
				className="domain-row-link"
				title={first.id}
				translate="no"
			>
				<span className="domain-cell__clip">
					{`${first.objectType.replaceAll("_", " ")} ${shortId(first.id)}`}
				</span>
			</Link>
			{others.length === 0 ? null : (
				<span className="domain-note">{`+${others.length}`}</span>
			)}
		</span>
	);
};

export const RunActions = ({ run }: { run: RunRow }): ReactElement | null => {
	const { handshake } = useConnection();
	const retry = useRetryJob();
	const promote = usePromoteJob();
	const ref = { queue: run.queue, id: run.id };
	const retryable = jobActionRefusal("retry", run) === null;
	const promotable = jobActionRefusal("promote", run) === null;
	if (!retryable && !promotable) return null;
	return (
		<>
			{retryable ? (
				<Button
					data-action-tone="info"
					variant="ghost"
					size="xs"
					disabled={handshake.readOnly}
					pending={retry.isPending}
					onClick={() =>
						retry.mutate(ref, {
							onSuccess: (next) =>
								toast.success({
									title: "Job retried",
									description: `${next.name} is ${jobStateLabel(next.state).toLowerCase()}.`,
								}),
						})
					}
				>
					<RotateCcw aria-hidden="true" data-icon="inline-start" />
					Retry
				</Button>
			) : null}
			{promotable ? (
				<Button
					variant="ghost"
					size="xs"
					disabled={handshake.readOnly}
					pending={promote.isPending}
					onClick={() =>
						promote.mutate(ref, {
							onSuccess: (next) =>
								toast.success({
									title: "Job set to run now",
									description: `${next.name} is ${jobStateLabel(next.state).toLowerCase()}.`,
								}),
						})
					}
				>
					<Play aria-hidden="true" data-icon="inline-start" />
					Run now
				</Button>
			) : null}
		</>
	);
};
