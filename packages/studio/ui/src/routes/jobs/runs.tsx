import { Button } from "@senly/ui/react/button";
import { Card } from "@senly/ui/react/card";
import { Checkbox } from "@senly/ui/react/checkbox";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/react/select";
import { Skeleton } from "@senly/ui/react/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/react/table";
import type { UseQueryResult } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { useVirtualizer } from "@tanstack/react-virtual";
import { CalendarRange, Layers, RefreshCw, X } from "lucide-react";
import type { MouseEvent, ReactElement, ReactNode, RefObject } from "react";
import { lazy, Suspense, useId, useMemo, useRef, useState } from "react";

import type {
	JobListState,
	JobsActivity,
	RunRow,
} from "../../../../src/lanes/jobs/contract";
import {
	JOB_LIST_STATES,
	jobListStateSchema,
} from "../../../../src/lanes/jobs/contract";
import { EmptyCell } from "../../components/cells";
import { DataTableToolbar } from "../../components/data-table/data-table-toolbar";
import { ListSearch } from "../../components/data-table/list-search";
import { ViewMenu } from "../../components/data-table/view-menu";
import type { DomainColumn } from "../../components/domain-columns";
import {
	cellClassName,
	headerClassName,
	resolveColumns,
	skeletonRowCount,
} from "../../components/domain-columns";
import { DomainEmpty } from "../../components/domain-list-table";
import { StatusBadge } from "../../components/status-badge";
import { TestClockBadge } from "../../components/test-clock-badge";
import { StreamTimeCell } from "../../components/time-cell";
import { explainDomainError } from "../../lib/domain-errors";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import {
	useJobRuns,
	useJobsActivity,
	useJobsOverview,
} from "../../lib/jobs-queries";
import { useSearchTerm } from "../../lib/search-term";
import { useRefresh } from "../../lib/use-refresh";
import { useConnection } from "../../shell/connection";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import type { ActivityRange } from "./activity-chart";
import { activitySeries } from "./activity-series";
import type { BulkJob } from "./bulk-bar";
import { JobsBulkBar } from "./bulk-bar";
import {
	failedReasonSummary,
	formatDurationMs,
	jobIdColumn,
	queueLabel,
} from "./format";
import { QueueActionsMenu } from "./queue-actions";
import { RunActions, RunRelatedCell } from "./run-cells";
import type { JobRunsSearch } from "./search";
import { runQueryFromSearch } from "./search";
import {
	formatSearchQuery,
	parseSearchQuery,
	withoutSearchField,
} from "./search-query";
import { JobStateBadge, jobStateLabel } from "./state-badge";

import "./runs.css";

const ActivityChart = lazy(() => import("./activity-chart"));

const route = getRouteApi("/jobs/runs");

const COUNT = new Intl.NumberFormat();
const RANGE = new Intl.DateTimeFormat(undefined, {
	month: "short",
	day: "numeric",
	hour: "numeric",
	minute: "2-digit",
});

const ALL = "__all";
const ALL_QUEUES = "All queues";
const ALL_STATES = "All states";

const PAGE = 50;
const ROW_HEIGHT = 36;
const OVERSCAN = 10;

const runKey = (run: Pick<RunRow, "queue" | "id">): string =>
	`${run.queue}\n${run.id}`;

const followRowLink = (event: MouseEvent<HTMLTableRowElement>): void => {
	if (
		event.target instanceof Element &&
		event.target.closest(
			"a, button, input, select, textarea, [role='button'], [role='checkbox']",
		) !== null
	) {
		return;
	}
	if (window.getSelection()?.isCollapsed === false) return;
	event.currentTarget
		.querySelector<HTMLAnchorElement>(".domain-rows__link")
		?.click();
};

const RUN_COLUMNS: ReadonlyArray<DomainColumn<RunRow>> = [
	{
		id: "scheduled",
		header: "Scheduled for",
		className: "job-runs__scheduled",
		kind: "datetime",
		priority: 1,
		cell: (run) => <StreamTimeCell iso={run.runAt ?? run.createdAt} />,
	},
	{
		id: "job",
		header: "Job",
		kind: "text",
		priority: 1,
		required: true,
		cell: (run) => (
			<Link
				to="/jobs/runs/$queue/$id"
				params={{ queue: run.queue, id: run.id }}
				state={{ from: "list" }}
				className="domain-rows__link job-runs__name"
				title={run.name}
				translate="no"
			>
				{run.name}
			</Link>
		),
	},
	{
		id: "type",
		header: "Type",
		kind: "text",
		priority: 2,
		title: (run) => run.type ?? undefined,
		cell: (run) =>
			run.type === null ? (
				<EmptyCell />
			) : (
				<span translate="no">{run.type}</span>
			),
	},
	{
		id: "state",
		header: "Status",
		kind: "status",
		priority: 1,
		className: "job-runs__state",
		title: (run) => jobStateLabel(run.state),
		cell: (run) => <JobStateBadge state={run.state} />,
	},
	{
		id: "attempts",
		header: "Attempt",
		kind: "count",
		priority: 2,
		cell: (run) =>
			run.maxAttempts === null
				? COUNT.format(run.attemptsMade)
				: `${COUNT.format(run.attemptsMade)}/${COUNT.format(run.maxAttempts)}`,
	},
	{
		id: "started",
		header: "Started",
		kind: "datetime",
		priority: 2,
		cell: (run) => <StreamTimeCell iso={run.processedAt} />,
	},
	{
		id: "duration",
		header: "Duration",
		kind: "count",
		priority: 2,
		cell: (run) =>
			run.durationMs === null ? (
				<span className="domain-cell__empty">—</span>
			) : (
				formatDurationMs(run.durationMs)
			),
	},
	{
		id: "reason",
		header: "Error",
		kind: "text",
		priority: 2,
		cell: (run) =>
			run.failedReason === null ? (
				<span className="domain-cell__empty">—</span>
			) : (
				<span className="job-runs__reason" title={run.failedReason}>
					{failedReasonSummary(run.failedReason)}
				</span>
			),
	},
	{
		id: "related",
		header: "Related object",
		kind: "text",
		priority: 3,
		cell: (run) => <RunRelatedCell run={run} />,
	},
	{
		id: "testClock",
		header: "Test clock",
		kind: "status",
		priority: 3,
		cell: (run) =>
			run.testClockId === null ? (
				<EmptyCell />
			) : (
				<TestClockBadge id={run.testClockId} />
			),
	},
	{
		id: "queue",
		header: "Queue",
		kind: "text",
		priority: 3,
		className: "job-runs__queue",
		title: (run) => run.queue,
		cell: (run) => queueLabel(run.queue),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		hiddenByDefault: true,
		cell: (run) => <StreamTimeCell iso={run.createdAt} />,
	},
	jobIdColumn((run) => run.id),
	{
		id: "actions",
		header: "Actions",
		kind: "status",
		priority: 1,
		hideHeader: true,
		required: true,
		cell: (run) => <RunActions run={run} />,
	},
];

const RunsTable = ({
	rows,
	columns,
	pending,
	busy,
	selected,
	rowsRef,
	empty,
	onToggle,
	onToggleAll,
}: {
	rows: ReadonlyArray<RunRow>;
	columns: ReadonlyArray<DomainColumn<RunRow>>;
	pending: boolean;
	busy: boolean;
	selected: ReadonlyMap<string, BulkJob>;
	rowsRef: RefObject<HTMLDivElement | null>;
	empty: ReactNode;
	onToggle: (run: RunRow, on: boolean) => void;
	onToggleAll: (on: boolean) => void;
}): ReactElement => {
	const schedule = columns.find((column) => column.id === "scheduled");
	const picked = rows.filter((run) => selected.has(runKey(run))).length;
	const virtualizer = useVirtualizer({
		count: pending ? 0 : rows.length,
		getScrollElement: () =>
			rowsRef.current?.querySelector<HTMLElement>(".senly-table__container") ??
			null,
		estimateSize: () => ROW_HEIGHT,
		overscan: OVERSCAN,
		getItemKey: (index) => {
			const run = rows[index];
			return run === undefined ? index : runKey(run);
		},
	});
	const windowRows = virtualizer.getVirtualItems();
	const before = windowRows[0]?.start ?? 0;
	const after =
		virtualizer.getTotalSize() - (windowRows[windowRows.length - 1]?.end ?? 0);
	const span = columns.length + 1;
	if (!pending && rows.length === 0) {
		return (
			<div
				ref={rowsRef}
				className="domain-rows"
				data-busy={busy}
				aria-busy={busy}
			>
				<Card>{empty}</Card>
			</div>
		);
	}
	return (
		<div
			ref={rowsRef}
			className="domain-rows"
			data-busy={busy}
			aria-busy={busy}
		>
			<Table
				className="domain-rows__table job-runs__table"
				density="compact"
				aria-label="Job runs"
				aria-rowcount={pending ? undefined : rows.length + 1}
			>
				<TableHeader>
					<TableRow aria-rowindex={pending ? undefined : 1}>
						<TableHead className="job-runs__select">
							<Checkbox
								checked={rows.length > 0 && picked === rows.length}
								indeterminate={picked > 0 && picked < rows.length}
								disabled={busy || rows.length === 0}
								aria-label="Select all loaded runs"
								onCheckedChange={(on: boolean) => onToggleAll(on)}
							/>
						</TableHead>
						{columns.map((column) => (
							<TableHead
								key={column.id}
								className={`job-runs__col job-runs__col--${column.id} ${headerClassName(column.kind) ?? ""}`.trim()}
								data-priority={column.priority}
							>
								{column.hideHeader === true ? (
									<span className="studio-visually-hidden">
										{column.header}
									</span>
								) : (
									column.header
								)}
							</TableHead>
						))}
					</TableRow>
				</TableHeader>
				<TableBody>
					{pending
						? Array.from({ length: skeletonRowCount(PAGE) }, (_, index) => (
								<TableRow
									key={index}
									className="domain-rows__row"
									aria-hidden="true"
								>
									<TableCell className="job-runs__select" />
									{columns.map((column) => (
										<TableCell
											key={column.id}
											className={cellClassName(column)}
											data-priority={column.priority}
										>
											<Skeleton
												className="domain-line"
												data-kind={column.kind}
											/>
										</TableCell>
									))}
								</TableRow>
							))
						: [
								before > 0 ? (
									<tr
										key="before"
										aria-hidden="true"
										className="job-runs__spacer"
									>
										<td colSpan={span} style={{ height: before }} />
									</tr>
								) : null,
								...windowRows.map((item) => {
									const run = rows[item.index];
									if (run === undefined) return null;
									const on = selected.has(runKey(run));
									return (
										<TableRow
											key={item.key}
											ref={virtualizer.measureElement}
											data-index={item.index}
											aria-rowindex={item.index + 2}
											className="domain-rows__row"
											data-selected={on}
											onClick={followRowLink}
										>
											<TableCell className="job-runs__select">
												<Checkbox
													checked={on}
													disabled={busy}
													aria-label={`Select ${run.name} #${run.id}`}
													onCheckedChange={(next: boolean) =>
														onToggle(run, next)
													}
												/>
											</TableCell>
											{columns.map((column) => (
												<TableCell
													key={column.id}
													className={cellClassName(column)}
													data-priority={column.priority}
													title={column.title?.(run)}
												>
													{column.cell(run)}
													{column.id === "job" && schedule ? (
														<span className="job-runs__inline-time">
															<span className="studio-visually-hidden">
																{schedule.header}{" "}
															</span>
															{schedule.cell(run)}
														</span>
													) : null}
												</TableCell>
											))}
										</TableRow>
									);
								}),
								after > 0 ? (
									<tr
										key="after"
										aria-hidden="true"
										className="job-runs__spacer"
									>
										<td colSpan={span} style={{ height: after }} />
									</tr>
								) : null,
							]}
				</TableBody>
			</Table>
		</div>
	);
};

const ActivitySection = ({
	activity,
	queue,
	state,
	range,
	onSelect,
}: {
	activity: UseQueryResult<JobsActivity, Error>;
	queue: string | undefined;
	state: JobListState | undefined;
	range: Partial<ActivityRange>;
	onSelect: (range: ActivityRange) => void;
}): ReactElement => {
	const headingId = useId();
	const data: JobsActivity | undefined = activity.data;
	const totals = { completed: 0, failed: 0 };
	for (const bucket of data?.buckets ?? []) {
		totals.completed += bucket.completed;
		totals.failed += bucket.failed;
	}

	return (
		<Card
			className="job-activity"
			role="region"
			aria-labelledby={headingId}
			data-busy={activity.isPlaceholderData}
			aria-busy={activity.isPlaceholderData}
		>
			<div className="job-activity__head">
				<h2 id={headingId} className="job-activity__title">
					Queue activity
				</h2>
				<span className="job-activity__period">Last 7 days</span>
				{data ? (
					<div className="job-activity__totals">
						{data.sampled ? (
							<span title="The busiest queues show a sample of their jobs.">
								Sampled
							</span>
						) : null}
						{activitySeries(state).map((series) => (
							<StatusBadge
								key={series}
								tone={series === "completed" ? "positive" : "negative"}
							>
								{COUNT.format(totals[series])} {series}
							</StatusBadge>
						))}
					</div>
				) : null}
			</div>
			{activity.error !== null && data === undefined ? (
				<p className="job-activity__note">
					{explainDomainError(activity.error).title}
					<Button
						data-action-tone="info"
						variant="outline"
						size="sm"
						onClick={() => {
							void activity.refetch();
						}}
					>
						Try again
					</Button>
				</p>
			) : data === undefined ? (
				<Skeleton className="job-activity__placeholder" />
			) : (
				<Suspense fallback={<Skeleton className="job-activity__placeholder" />}>
					<ActivityChart
						activity={data}
						queue={queue}
						state={state}
						range={range}
						onSelect={onSelect}
					/>
				</Suspense>
			)}
		</Card>
	);
};

export const JobRunsPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const { handshake } = useConnection();

	const query = useMemo(() => runQueryFromSearch(search), [search]);
	const runs = useJobRuns(query);
	const overview = useJobsOverview();
	const activity = useJobsActivity({
		queue: search.queue,
		state: search.state,
	});

	const setSearch = (patch: Partial<JobRunsSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	const box = useSearchTerm(search.q ?? "", (term) =>
		setSearch({ q: term.trim() === "" ? undefined : term }),
	);
	const searchInput = useRef<HTMLInputElement>(null);
	const parsedSearch = parseSearchQuery(search.q ?? "");

	const rows = useMemo(
		() => runs.data?.pages.flatMap((page) => page.data) ?? [],
		[runs.data],
	);

	const scope = JSON.stringify(query);
	const [selection, setSelection] = useState<{
		scope: string;
		jobs: ReadonlyMap<string, BulkJob>;
	}>({ scope, jobs: new Map() });
	if (selection.scope !== scope) setSelection({ scope, jobs: new Map() });
	const selected: ReadonlyMap<string, BulkJob> =
		selection.scope === scope ? selection.jobs : new Map();
	const select = (next: Map<string, BulkJob>): void =>
		setSelection({ scope, jobs: next });

	const latest = new Map(rows.map((run) => [runKey(run), run]));
	const selectedJobs = [...selected.entries()].map(
		([key, job]) => latest.get(key) ?? job,
	);

	const { refresh, refreshing } = useRefresh(() =>
		Promise.all([runs.refetch(), activity.refetch()]),
	);
	const rowsRef = useListHotkeys({
		resource: "job_runs",
		search: { ref: searchInput, label: "Search runs" },
		hasRows: runs.error === null && rows.length > 0,
	});

	const queues = overview.data?.queues ?? [];
	const queueSummary = queues.find((queue) => queue.name === search.queue);
	const queueItems: Record<string, string> = {};
	queueItems[ALL] = ALL_QUEUES;
	for (const queue of queues) {
		queueItems[queue.name] = queueLabel(queue.name, queue.key);
	}
	if (search.queue !== undefined && queueItems[search.queue] === undefined) {
		queueItems[search.queue] = queueLabel(search.queue);
	}
	const stateItems: Record<string, string> = {};
	stateItems[ALL] = ALL_STATES;
	for (const state of JOB_LIST_STATES) stateItems[state] = jobStateLabel(state);

	const rangeLabel =
		search.from === undefined && search.to === undefined
			? null
			: search.from !== undefined && search.to !== undefined
				? RANGE.formatRange(new Date(search.from), new Date(search.to))
				: search.from !== undefined
					? `From ${RANGE.format(new Date(search.from))}`
					: `Until ${RANGE.format(new Date(search.to ?? ""))}`;

	const filters: ListFilter[] = [];
	if (search.queue !== undefined) {
		filters.push({
			kind: "value",
			label: "queue",
			value: queueItems[search.queue] ?? search.queue,
		});
	}
	if (search.state !== undefined) {
		filters.push({
			kind: "value",
			label: "state",
			value: jobStateLabel(search.state),
		});
	}
	if (search.q !== undefined) {
		filters.push({ kind: "term", label: "search", value: search.q });
	}
	if (rangeLabel !== null) {
		filters.push({ kind: "value", label: "time", value: rangeLabel });
	}
	const filtered = emptyFilterCopy("runs", filters);
	const clearFilters = (): void => {
		box.clear();
		void navigate({ search: { columns: search.columns }, replace: true });
	};

	const moreButton =
		runs.hasNextPage === true ? (
			<Button
				variant="outline"
				size="sm"
				pending={runs.isFetchingNextPage}
				onClick={() => {
					void runs.fetchNextPage();
				}}
			>
				{rows.length === 0 ? "Search older runs" : "Load more runs"}
			</Button>
		) : null;

	const empty =
		runs.hasNextPage === true ? (
			<DomainEmpty
				title="No matches among the newest runs"
				body="Older runs have not been searched yet."
				action={moreButton}
			/>
		) : filtered === null ? (
			<DomainEmpty
				title="No job runs yet"
				body="Runs appear here as the app's queues take on jobs."
			/>
		) : (
			<DomainEmpty
				title={filtered.title}
				body={filtered.body}
				action={
					<Button variant="outline" size="sm" onClick={clearFilters}>
						{filtered.action}
					</Button>
				}
			/>
		);

	const selectedText =
		selected.size === 0
			? ""
			: selected.size === 1
				? "1 job selected"
				: `${COUNT.format(selected.size)} jobs selected`;

	const removeTerm = (next: string): void => {
		box.change(next);
		if (next) box.submit();
		searchInput.current?.focus();
	};

	return (
		<>
			<div className="job-runs__scope" role="group" aria-label="Queue controls">
				<div className="job-runs__filters">
					<Select
						items={queueItems}
						value={search.queue ?? ALL}
						onValueChange={(next: string | null) => {
							if (next === null) return;
							setSearch({ queue: next === ALL ? undefined : next });
						}}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label="Filter by queue"
						>
							<Layers aria-hidden="true" size={14} />
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{Object.entries(queueItems).map(([value, label]) => (
								<SelectItem key={value} value={value}>
									{label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<Select
						items={stateItems}
						value={search.state ?? ALL}
						onValueChange={(next: string | null) => {
							if (next === null) return;
							setSearch({
								state:
									next === ALL ? undefined : jobListStateSchema.parse(next),
							});
						}}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label="Filter by state"
						>
							<SelectValue>
								{search.state ? (
									<JobStateBadge state={search.state} />
								) : (
									ALL_STATES
								)}
							</SelectValue>
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={ALL}>{ALL_STATES}</SelectItem>
							{JOB_LIST_STATES.map((state) => (
								<SelectItem key={state} value={state}>
									<JobStateBadge state={state} />
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
				<div className="job-runs__queue-actions">
					<Button
						variant="outline"
						size="icon"
						aria-label="Refresh runs"
						title="Refresh runs"
						pending={refreshing}
						onClick={refresh}
					>
						<RefreshCw aria-hidden="true" />
					</Button>
					{queueSummary ? (
						<QueueActionsMenu queue={queueSummary} size="default" />
					) : null}
				</div>
			</div>

			<ActivitySection
				activity={activity}
				queue={search.queue}
				state={search.state}
				range={{ from: search.from, to: search.to }}
				onSelect={(range) => setSearch(range)}
			/>

			<DataTableToolbar
				search={
					<ListSearch
						box={box}
						inputRef={searchInput}
						placeholder="Search runs or field:value"
						label="Search runs or field:value"
						shortcut="/"
						maxLength={500}
					/>
				}
				filters={
					<>
						{rangeLabel ? (
							<Button
								variant="outline"
								className="job-runs__filter"
								aria-label={`Clear time range: ${rangeLabel}`}
								title={`Clear time range: ${rangeLabel}`}
								onClick={() => {
									setSearch({ from: undefined, to: undefined });
									searchInput.current?.focus();
								}}
							>
								<CalendarRange aria-hidden="true" data-icon="inline-start" />
								<span>{rangeLabel}</span>
								<X aria-hidden="true" data-icon="inline-end" />
							</Button>
						) : null}
						{parsedSearch.fields.map((token, index) => (
							<Button
								key={`${token.field}:${index}`}
								variant="outline"
								className="job-runs__filter"
								aria-label={`Clear ${token.field} filter`}
								title={`${token.field}: ${token.value}`}
								onClick={() =>
									removeTerm(withoutSearchField(search.q ?? "", index))
								}
							>
								<span translate="no">
									{token.field}: {token.value}
								</span>
								<X aria-hidden="true" data-icon="inline-end" />
							</Button>
						))}
						{parsedSearch.fields.length > 0 && parsedSearch.text ? (
							<Button
								variant="outline"
								className="job-runs__filter"
								aria-label="Clear search text"
								onClick={() =>
									removeTerm(
										formatSearchQuery({
											fields: parsedSearch.fields,
											text: "",
										}),
									)
								}
							>
								<span>{parsedSearch.text}</span>
								<X aria-hidden="true" data-icon="inline-end" />
							</Button>
						) : null}
					</>
				}
				filtered={filtered !== null}
				onReset={clearFilters}
				end={
					<ViewMenu
						columns={RUN_COLUMNS}
						value={search.columns}
						onChange={(columns) => setSearch({ columns })}
					/>
				}
			/>

			{runs.error !== null && rows.length === 0 ? (
				<DomainErrorPanel
					error={runs.error}
					onRetry={() => {
						void runs.refetch();
					}}
				>
					{filtered === null ? null : (
						<Button variant="outline" size="sm" onClick={clearFilters}>
							Clear filters
						</Button>
					)}
				</DomainErrorPanel>
			) : (
				<>
					<RunsTable
						rows={rows}
						columns={resolveColumns(RUN_COLUMNS, search.columns)}
						pending={runs.isPending}
						busy={runs.isPlaceholderData}
						selected={selected}
						rowsRef={rowsRef}
						empty={empty}
						onToggle={(run, on) => {
							const next = new Map(selected);
							if (on) next.set(runKey(run), run);
							else next.delete(runKey(run));
							select(next);
						}}
						onToggleAll={(on) => {
							const next = new Map(selected);
							for (const run of rows) {
								if (on) next.set(runKey(run), run);
								else next.delete(runKey(run));
							}
							select(next);
						}}
					/>
					{rows.length === 0 ? null : (
						<div className="job-runs__foot">
							<span>
								{rows.length === 1
									? "Showing 1 run"
									: `Showing ${COUNT.format(rows.length)} runs`}
							</span>
							{moreButton}
						</div>
					)}
				</>
			)}

			<p className="studio-visually-hidden" role="status">
				{selectedText}
			</p>
			{selected.size === 0 ? null : (
				<JobsBulkBar
					jobs={selectedJobs}
					readOnly={handshake.readOnly}
					onClear={() => select(new Map())}
				/>
			)}
		</>
	);
};
