import { Button } from "@senly/ui/button";
import { Link } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import type { ReactElement } from "react";

import type { JobErrorGroup } from "../../../../src/lanes/jobs/contract";
import { JOBS_SAMPLE_CAP } from "../../../../src/lanes/jobs/contract";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { TimeCell } from "../../components/time-cell";
import { listTimeTitle } from "../../lib/domain-format";
import { useJobErrors } from "../../lib/jobs-queries";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import { queueLabel } from "./format";
import { errorGroupRunsSearch, failureCount } from "./insights";

import "./insights.css";

const COUNT = new Intl.NumberFormat("en-US");
const SAMPLE_CAP = COUNT.format(JOBS_SAMPLE_CAP);

/** Twenty-four bars in a fixed box; a quiet hour keeps a hairline so the axis reads as time, not as missing data. */
export const ErrorTrend = ({
	hourly,
}: {
	hourly: readonly number[];
}): ReactElement => {
	const peak = Math.max(0, ...hourly);
	const step = 2;
	const height = 16;
	return (
		<svg
			className="jobs-insights__trend"
			viewBox={`0 0 ${hourly.length * step} ${height}`}
			preserveAspectRatio="none"
			role="img"
			aria-label={`Failures per hour over the last 24 hours, at most ${failureCount(peak)} in one hour`}
		>
			{hourly.map((count, hour) => {
				const barHeight =
					count === 0 || peak === 0
						? 0.5
						: Math.max(2, (count / peak) * height);
				return (
					<rect
						// biome-ignore lint/suspicious/noArrayIndexKey: each bar is a fixed hour slot
						key={hour}
						x={hour * step}
						y={height - barHeight}
						width={step - 0.5}
						height={barHeight}
						data-quiet={count === 0}
					/>
				);
			})}
		</svg>
	);
};

/** `from` is the window's start, so "Show runs" lists the same 24 hours. */
type ErrorRow = JobErrorGroup & { id: string; from: string };

const joined = (values: readonly string[]): string => values.join(", ");

const COLUMNS: ReadonlyArray<DomainColumn<ErrorRow>> = [
	{
		id: "error",
		header: "Error",
		kind: "text",
		priority: 1,
		className: "jobs-errors__error",
		title: (group) => group.sampleMessage,
		cell: (group) => (
			<span className="jobs-errors__stack">
				<span className="jobs-errors__class" translate="no">
					{group.errorClass}
				</span>
				<span className="jobs-errors__message">{group.message}</span>
			</span>
		),
	},
	{
		id: "count",
		header: "Failures",
		kind: "count",
		priority: 1,
		cell: (group) => COUNT.format(group.count),
	},
	{
		id: "trend",
		header: "Last 24 hours",
		kind: "text",
		priority: 2,
		cell: (group) => <ErrorTrend hourly={group.hourly} />,
	},
	{
		id: "queues",
		header: "Queues",
		kind: "text",
		priority: 3,
		className: "jobs-errors__list",
		title: (group) => joined(group.queues),
		cell: (group) => joined(group.queues.map((queue) => queueLabel(queue))),
	},
	{
		id: "names",
		header: "Job names",
		kind: "id",
		priority: 3,
		className: "jobs-errors__list",
		title: (group) => joined(group.names),
		cell: (group) => <span translate="no">{joined(group.names)}</span>,
	},
	{
		id: "last-seen",
		header: "Last seen",
		kind: "datetime",
		priority: 2,
		title: (group) => `First seen ${listTimeTitle(group.firstSeen)}`,
		cell: (group) => <TimeCell iso={group.lastSeen} />,
	},
	{
		id: "links",
		header: "Links",
		kind: "text",
		priority: 1,
		className: "domain-cell--actions",
		cell: (group) => (
			<span className="jobs-insights__links">
				<Link
					to="/jobs/runs/$queue/$id"
					params={{ queue: group.latest.queue, id: group.latest.id }}
					search={{ tab: "error" }}
					className="domain-rows__link domain-field__link"
				>
					Open latest job
				</Link>
				<Link
					to="/jobs/runs"
					search={errorGroupRunsSearch(group, group.from)}
					className="domain-field__link"
				>
					Show runs
				</Link>
			</span>
		),
	},
];

export const JobErrorsPage = (): ReactElement => {
	const errors = useJobErrors();
	const data = errors.data;
	const rows: ErrorRow[] =
		data?.groups.map((group) => ({
			...group,
			id: group.fingerprint,
			from: data.from,
		})) ?? [];
	const total = rows.reduce((sum, group) => sum + group.count, 0);
	const rowsRef = useListHotkeys({
		resource: "job_errors",
		hasRows: errors.error === null && rows.length > 0,
	});

	return (
		<section className="jobs-insights" aria-labelledby="jobs-errors-title">
			<div className="jobs-insights__head">
				<div className="jobs-insights__heading">
					<h2 id="jobs-errors-title" className="jobs-insights__title">
						Error groups
					</h2>
					<p className="jobs-insights__window">
						{errors.data === undefined || rows.length === 0
							? "Last 24 hours"
							: `Last 24 hours · ${failureCount(total)} in ${rows.length === 1 ? "1 group" : `${COUNT.format(rows.length)} groups`}`}
					</p>
				</div>
				<Button
					variant="ghost"
					size="icon"
					className="domain-list__refresh"
					aria-label="Refresh error groups"
					data-busy={errors.isFetching}
					onClick={() => {
						void errors.refetch();
					}}
				>
					<RefreshCw size={14} aria-hidden="true" />
				</Button>
			</div>

			{errors.data?.sampled === true ? (
				<p className="jobs-insights__note">
					{`Counts cover the newest ${SAMPLE_CAP} failed jobs in each queue.`}
				</p>
			) : null}

			{errors.error !== null ? (
				<DomainErrorPanel
					error={errors.error}
					showBack={false}
					onRetry={() => {
						void errors.refetch();
					}}
				/>
			) : (
				<DomainListTable
					label="Error groups"
					columns={COLUMNS}
					rows={rows}
					pending={errors.isPending}
					fetching={errors.isFetching}
					limit={8}
					rowsRef={rowsRef}
					empty={
						<DomainEmpty
							title="No failures in the last 24 hours"
							body="Failed jobs appear here, grouped by error class and message."
						/>
					}
				/>
			)}
		</section>
	);
};
