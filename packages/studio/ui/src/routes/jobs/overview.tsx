// Adapted from Workbench (github.com/pontusab/workbench), MIT © 2026 Pontus Abrahamsson.
import { buttonVariants } from "@senly/ui/button";
import { Skeleton } from "@senly/ui/skeleton";
import { Link, useNavigate } from "@tanstack/react-router";
import { CircleAlert, TriangleAlert } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type { JobListState } from "../../../../src/lanes/jobs/contract";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { StatusBadge } from "../../components/status-badge";
import { useJobsOverview } from "../../lib/jobs-queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import { queueLabel } from "./format";
import { QueueActionsMenu } from "./queue-actions";
import {
	buildAttention,
	hourlyWindowStart,
	QueueCount,
	QueueSparkline,
	QueueWorkers,
	sumHourly,
} from "./queue-card";
import type { AttentionItem, OverviewQueue } from "./queue-card";

import "./overview.css";

const COUNT = new Intl.NumberFormat("en-US");

/** A handful of queues fills one screen; more than this collapses behind "Show N more". */
const ATTENTION_SHOWN = 3;

type QueueRow = OverviewQueue & { id: string; from: string };

const countColumn = (
	state: JobListState,
	header: string,
	priority: 1 | 2 | 3,
): DomainColumn<QueueRow> => ({
	id: state,
	header,
	kind: "count",
	priority,
	cell: (queue) => (
		<QueueCount queue={queue} state={state} count={queue.counts[state]} />
	),
});

const COLUMNS: ReadonlyArray<DomainColumn<QueueRow>> = [
	{
		id: "queue",
		header: "Queue",
		kind: "text",
		priority: 1,
		title: (queue) => queue.name,
		cell: (queue) => (
			<span className="domain-status-cell">
				<Link
					to="/jobs/runs"
					search={{ queue: queue.name }}
					className="domain-rows__link domain-rows__name"
				>
					{queueLabel(queue.name, queue.key)}
				</Link>
				{queue.paused ? <StatusBadge tone="warning">Paused</StatusBadge> : null}
			</span>
		),
	},
	{
		id: "workers",
		header: "Workers",
		kind: "count",
		priority: 2,
		cell: (queue) => <QueueWorkers queue={queue} />,
	},
	{
		id: "trend",
		header: "Last 24 hours",
		kind: "text",
		priority: 3,
		cell: (queue) => (
			<QueueSparkline
				hourly={queue.hourly}
				label={queueLabel(queue.name, queue.key)}
			/>
		),
	},
	countColumn("active", "Active", 1),
	{
		id: "waiting",
		header: "Waiting",
		kind: "count",
		priority: 1,
		// A paused queue holds its waiting jobs under `paused`; they still wait.
		cell: (queue) => (
			<QueueCount
				queue={queue}
				state={queue.paused ? "paused" : "waiting"}
				count={queue.counts.waiting + queue.counts.paused}
			/>
		),
		title: (queue) =>
			queue.counts.prioritized + queue.counts["waiting-children"] === 0
				? undefined
				: `Also waiting: ${COUNT.format(queue.counts.prioritized)} prioritized, ${COUNT.format(queue.counts["waiting-children"])} on child jobs`,
	},
	countColumn("delayed", "Delayed", 2),
	countColumn("failed", "Failed", 1),
	{
		id: "completed",
		header: "Completed (24h)",
		kind: "count",
		priority: 2,
		cell: (queue) => (
			<QueueCount
				queue={queue}
				state="completed"
				count={sumHourly(queue.hourly).completed}
				from={queue.from}
			/>
		),
	},
	{
		id: "actions",
		header: "Actions",
		kind: "text",
		priority: 1,
		className: "domain-cell--actions",
		cell: (queue) => (
			// The row follows its queue link on click and React bubbles portal events through the tree,
			// so clicks inside the menu or its dialog stop here.
			// oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- only stops bubbling; the controls inside handle input
			<span
				className="domain-cell__actions"
				onClick={(event) => event.stopPropagation()}
			>
				<QueueActionsMenu queue={queue} compact />
			</span>
		),
	},
];

/** `whenNonZero` totals show only while jobs sit in that state, e.g. behind a paused queue. */
const TOTALS: ReadonlyArray<{
	state: JobListState;
	label: string;
	whenNonZero?: true;
}> = [
	{ state: "active", label: "Active" },
	{ state: "waiting", label: "Waiting" },
	{ state: "paused", label: "Paused", whenNonZero: true },
	{ state: "delayed", label: "Delayed" },
	{ state: "failed", label: "Failed" },
	{ state: "completed", label: "Completed (24h)" },
];

const Totals = ({
	values,
	from,
}: {
	values: Record<JobListState, number> | null;
	from: string | undefined;
}): ReactElement => (
	<dl className="jobs-overview__totals" aria-busy={values === null}>
		{TOTALS.flatMap(({ state, label, whenNonZero }) =>
			whenNonZero === true && (values === null || values[state] <= 0)
				? []
				: [
						<div key={state} className="jobs-overview__total">
							<dt className="jobs-overview__total-label">{label}</dt>
							<dd className="jobs-overview__total-value">
								{values === null ? (
									<Skeleton className="jobs-overview__total-skeleton" />
								) : (
									<Link
										to="/jobs/runs"
										search={{
											state,
											from: state === "completed" ? from : undefined,
										}}
										className="jobs-overview__count"
										data-zero={values[state] === 0}
										aria-label={`${COUNT.format(values[state])} ${label.toLowerCase()}`}
									>
										{COUNT.format(values[state])}
									</Link>
								)}
							</dd>
						</div>,
					],
		)}
	</dl>
);

const Attention = ({
	items,
}: {
	items: ReadonlyArray<AttentionItem>;
}): ReactElement => {
	const [expanded, setExpanded] = useState(false);
	const revealed = useRef(false);
	const listRef = useRef<HTMLUListElement>(null);
	const idPrefix = useId();
	const shown = expanded ? items : items.slice(0, ATTENTION_SHOWN);
	const hidden = items.length - shown.length;

	// The "Show more" button unmounts on click, so focus moves to the first item it revealed.
	useEffect(() => {
		if (!expanded || revealed.current) return;
		revealed.current = true;
		listRef.current
			?.querySelectorAll<HTMLAnchorElement>("a")
			[ATTENTION_SHOWN]?.focus();
	}, [expanded]);

	return (
		<section
			className="jobs-overview__section"
			aria-labelledby="jobs-attention"
		>
			<h2 id="jobs-attention" className="jobs-overview__heading">
				Needs attention
			</h2>
			{items.length === 0 ? (
				<p className="domain-panel__empty">No queue needs attention.</p>
			) : (
				<ul ref={listRef} className="jobs-overview__attention">
					{shown.map((item) => (
						<li
							key={item.id}
							className="jobs-overview__alert"
							data-tone={item.tone}
						>
							{item.tone === "negative" ? (
								<TriangleAlert size={14} aria-hidden="true" />
							) : (
								<CircleAlert size={14} aria-hidden="true" />
							)}
							<span
								id={`${idPrefix}-${item.id}`}
								className="jobs-overview__alert-text"
							>
								{item.text}
							</span>
							<Link
								to="/jobs/runs"
								search={{ queue: item.queue, state: item.state }}
								className={buttonVariants({ variant: "link", size: "sm" })}
								aria-describedby={`${idPrefix}-${item.id}`}
							>
								{item.linkLabel}
							</Link>
						</li>
					))}
				</ul>
			)}
			{hidden > 0 ? (
				<button
					type="button"
					className={buttonVariants({
						variant: "ghost",
						size: "sm",
						className: "jobs-overview__more",
					})}
					onClick={() => setExpanded(true)}
				>
					{hidden === 1 ? "Show 1 more" : `Show ${COUNT.format(hidden)} more`}
				</button>
			) : null}
		</section>
	);
};

export const JobsOverviewPage = (): ReactElement => {
	const overview = useJobsOverview();
	const navigate = useNavigate();
	const data = overview.data;
	const from =
		data === undefined ? undefined : hourlyWindowStart(data.computedAt);

	const rows = useMemo<QueueRow[]>(
		() =>
			data === undefined
				? []
				: data.queues.map((queue) => ({
						...queue,
						id: queue.name,
						from: hourlyWindowStart(data.computedAt),
					})),
		[data],
	);

	const totals = useMemo(() => {
		if (data === undefined) return null;
		let completed = 0;
		for (const queue of data.queues)
			completed += sumHourly(queue.hourly).completed;
		return { ...data.totals, completed };
	}, [data]);

	const attention = useMemo(
		() => (data === undefined ? [] : buildAttention(data.queues)),
		[data],
	);

	const rowsRef = useListHotkeys({
		resource: "jobs_queues",
		hasRows: overview.error === null && rows.length > 0,
	});

	// Keyed on names, not data, so a poll every few seconds leaves the palette's actions untouched.
	const queueKeys = rows
		.map((queue) => `${queue.name}\u0000${queue.key}`)
		.join("\u0001");
	const actions = useMemo<StudioAction[]>(
		() =>
			queueKeys === ""
				? []
				: queueKeys.split("\u0001").map((entry) => {
						const [name = "", key = ""] = entry.split("\u0000");
						const label = queueLabel(name, key);
						return {
							id: `jobs.open_runs.${name}`,
							label: `Open ${label} runs`,
							group: "This page",
							keywords: ["queue", "jobs", name],
							run: () => {
								void navigate({ to: "/jobs/runs", search: { queue: name } });
							},
						};
					}),
		[queueKeys, navigate],
	);
	useRegisterActions(actions);

	if (overview.error !== null) {
		return (
			<DomainErrorPanel
				error={overview.error}
				showBack={false}
				onRetry={() => {
					void overview.refetch();
				}}
			/>
		);
	}

	const empty = data !== undefined && data.queues.length === 0;

	return (
		<div className="jobs-overview">
			{empty ? null : <Totals values={totals} from={from} />}
			{data === undefined || empty ? null : <Attention items={attention} />}
			<section className="jobs-overview__section" aria-labelledby="jobs-queues">
				<h2 id="jobs-queues" className="jobs-overview__heading">
					Queues
				</h2>
				<DomainListTable
					label="Queues"
					columns={COLUMNS}
					rows={rows}
					pending={overview.isPending}
					fetching={false}
					limit={6}
					rowsRef={rowsRef}
					empty={
						<DomainEmpty
							title="No queues"
							body="Queues appear here once the app defines them."
						/>
					}
				/>
			</section>
		</div>
	);
};
