import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { Checkbox } from "@senly/ui/checkbox";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@senly/ui/input-group";
import { Kbd } from "@senly/ui/kbd";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { Skeleton } from "@senly/ui/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@senly/ui/table";
import type { UseQueryResult } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { LoaderCircle, RefreshCw, Search, X } from "lucide-react";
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
import type { DomainColumn } from "../../components/domain-columns";
import {
	cellClassName,
	headerClassName,
	skeletonRowCount,
} from "../../components/domain-columns";
import { DomainEmpty } from "../../components/domain-list-table";
import { TimeCell } from "../../components/time-cell";
import { explainDomainError } from "../../lib/domain-errors";
import type { ListFilter } from "../../lib/empty-filter-copy";
import { emptyFilterCopy } from "../../lib/empty-filter-copy";
import {
	useJobRuns,
	useJobsActivity,
	useJobsOverview,
} from "../../lib/jobs-queries";
import { useSearchTerm } from "../../lib/search-term";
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

/** The filters' "no filter" option — a Select needs a non-empty value. */
const ALL = "__all";
const ALL_QUEUES = "All queues";
const ALL_STATES = "All states";

/** Matches the lane's default page, so the skeleton fills about what the first page will. */
const PAGE = 50;

/** One active filter shown as a removable chip; `title` holds the raw value when `value` is a display label. */
type FilterChip = {
	key: string;
	label: string;
	value: string;
	title?: string;
	mono: boolean;
	clearLabel: string;
	onClear: () => void;
};

/** Job ids are unique per queue only. */
const runKey = (run: Pick<RunRow, "queue" | "id">): string =>
	`${run.queue}\n${run.id}`;

/** A row click follows its link, except on its own controls or after a text selection, so copying never navigates. */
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
	jobIdColumn((run) => run.id),
	{
		id: "job",
		header: "Job",
		kind: "text",
		priority: 1,
		cell: (run) => (
			<div className="job-runs__job">
				<Link
					to="/jobs/runs/$queue/$id"
					params={{ queue: run.queue, id: run.id }}
					state={{ from: "list" }}
					className="domain-rows__link"
					title={run.name}
					translate="no"
				>
					{run.name}
				</Link>
				{run.type === null ? null : (
					<span className="job-runs__type" title={run.type} translate="no">
						{run.type}
					</span>
				)}
			</div>
		),
	},
	{
		id: "state",
		header: "State",
		kind: "status",
		priority: 1,
		className: "job-runs__state",
		title: (run) => jobStateLabel(run.state),
		cell: (run) => <JobStateBadge state={run.state} />,
	},
	{
		id: "queue",
		header: "Queue",
		kind: "text",
		priority: 2,
		className: "job-runs__queue",
		title: (run) => run.queue,
		cell: (run) => queueLabel(run.queue),
	},
	{
		id: "reason",
		header: "Failed reason",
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
		id: "duration",
		header: "Duration",
		kind: "count",
		priority: 3,
		cell: (run) =>
			run.durationMs === null ? (
				<span className="domain-cell__empty">—</span>
			) : (
				formatDurationMs(run.durationMs)
			),
	},
	{
		id: "attempts",
		header: "Attempts",
		kind: "count",
		priority: 3,
		cell: (run) => COUNT.format(run.attemptsMade),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (run) => <TimeCell iso={run.createdAt} />,
	},
];

const RunsTable = ({
	rows,
	pending,
	busy,
	selected,
	rowsRef,
	empty,
	onToggle,
	onToggleAll,
}: {
	rows: ReadonlyArray<RunRow>;
	pending: boolean;
	busy: boolean;
	selected: ReadonlyMap<string, BulkJob>;
	rowsRef: RefObject<HTMLDivElement | null>;
	empty: ReactNode;
	onToggle: (run: RunRow, on: boolean) => void;
	onToggleAll: (on: boolean) => void;
}): ReactElement => {
	const picked = rows.filter((run) => selected.has(runKey(run))).length;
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
			>
				<TableHeader>
					<TableRow>
						<TableHead className="job-runs__select">
							<Checkbox
								checked={rows.length > 0 && picked === rows.length}
								indeterminate={picked > 0 && picked < rows.length}
								disabled={busy || rows.length === 0}
								aria-label="Select all loaded runs"
								onCheckedChange={(on: boolean) => onToggleAll(on)}
							/>
						</TableHead>
						{RUN_COLUMNS.map((column) => (
							<TableHead
								key={column.id}
								className={`job-runs__col job-runs__col--${column.id} ${headerClassName(column.kind) ?? ""}`.trim()}
								data-priority={column.priority}
							>
								{column.header}
							</TableHead>
						))}
					</TableRow>
				</TableHeader>
				<TableBody>
					{pending
						? Array.from({ length: skeletonRowCount(PAGE) }, (_, index) => (
								<TableRow
									// biome-ignore lint/suspicious/noArrayIndexKey: identical placeholder rows
									key={index}
									className="domain-rows__row"
									aria-hidden="true"
								>
									<TableCell className="job-runs__select" />
									{RUN_COLUMNS.map((column) => (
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
						: rows.map((run) => {
								const on = selected.has(runKey(run));
								return (
									<TableRow
										key={runKey(run)}
										className="domain-rows__row"
										data-selected={on}
										onClick={followRowLink}
									>
										<TableCell className="job-runs__select">
											<Checkbox
												checked={on}
												disabled={busy}
												aria-label={`Select ${run.name} #${run.id}`}
												onCheckedChange={(next: boolean) => onToggle(run, next)}
											/>
										</TableCell>
										{RUN_COLUMNS.map((column) => (
											<TableCell
												key={column.id}
												className={cellClassName(column)}
												data-priority={column.priority}
												title={column.title?.(run)}
											>
												{column.cell(run)}
											</TableCell>
										))}
									</TableRow>
								);
							})}
				</TableBody>
			</Table>
		</div>
	);
};

const ActivitySection = ({
	activity,
	queue,
	queueName,
	state,
	searched,
	range,
	onSelect,
	onClear,
}: {
	activity: UseQueryResult<JobsActivity, Error>;
	queue: string | undefined;
	queueName: string | undefined;
	state: JobListState | undefined;
	searched: boolean;
	range: Partial<ActivityRange>;
	onSelect: (range: ActivityRange) => void;
	onClear: () => void;
}): ReactElement => {
	const headingId = useId();
	const sectionRef = useRef<HTMLElement>(null);
	const data: JobsActivity | undefined = activity.data;
	const totals = { completed: 0, failed: 0 };
	for (const bucket of data?.buckets ?? []) {
		totals.completed += bucket.completed;
		totals.failed += bucket.failed;
	}
	const ranged = range.from !== undefined || range.to !== undefined;

	return (
		<section
			ref={sectionRef}
			className="job-activity"
			aria-labelledby={headingId}
			data-busy={activity.isPlaceholderData}
			aria-busy={activity.isPlaceholderData}
		>
			<div className="job-activity__head">
				<h2 id={headingId} className="job-activity__title">
					Activity
				</h2>
				<span className="job-activity__meta">
					<span>
						{queueName === undefined
							? "Last 7 days"
							: `${queueName} · Last 7 days`}
					</span>
					{data === undefined ? null : (
						<>
							{activitySeries(state).map((series) => (
								<span key={series} className="job-activity__key">
									<span
										className="job-activity__swatch"
										data-series={series}
										aria-hidden="true"
									/>
									{`${COUNT.format(totals[series])} ${series}`}
								</span>
							))}
							{data.sampled ? (
								<span title="The busiest queues show a sample of their jobs.">
									Sampled
								</span>
							) : null}
						</>
					)}
					{searched ? <span>Not filtered by search</span> : null}
				</span>
				{ranged ? (
					<Button
						variant="ghost"
						size="sm"
						className="job-activity__clear"
						onClick={() => {
							onClear();
							// The button leaves with the range, so focus moves to the chart.
							sectionRef.current
								?.querySelector<HTMLElement>(".job-activity__plot")
								?.focus();
						}}
					>
						Clear range
					</Button>
				) : null}
			</div>
			{activity.error !== null && data === undefined ? (
				<p className="job-activity__note">
					{explainDomainError(activity.error).title}
					<Button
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
		</section>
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

	// A selection belongs to the feed it was made in; changing a filter drops it, so returning does not restore it.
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

	// The bulk bar reads each job's state from the latest poll, so a job retried meanwhile is not retried again.
	const latest = new Map(rows.map((run) => [runKey(run), run]));
	const selectedJobs = [...selected.entries()].map(
		([key, job]) => latest.get(key) ?? job,
	);

	const [refreshing, setRefreshing] = useState(false);
	const rowsRef = useListHotkeys({
		resource: "job_runs",
		search: { ref: searchInput, label: "Search runs" },
		hasRows: runs.error === null && rows.length > 0,
	});

	const queues = overview.data?.queues ?? [];
	const queueSummary = queues.find((queue) => queue.name === search.queue);
	const queueItems: Record<string, string> = { [ALL]: ALL_QUEUES };
	for (const queue of queues) {
		queueItems[queue.name] = queueLabel(queue.name, queue.key);
	}
	if (search.queue !== undefined && queueItems[search.queue] === undefined) {
		queueItems[search.queue] = queueLabel(search.queue);
	}
	const stateItems: Record<string, string> = { [ALL]: ALL_STATES };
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
		void navigate({ search: {}, replace: true });
	};

	const moreButton =
		runs.hasNextPage === true ? (
			<Button
				variant="outline"
				size="sm"
				disabled={runs.isFetchingNextPage}
				aria-busy={runs.isFetchingNextPage}
				onClick={() => {
					void runs.fetchNextPage();
				}}
			>
				{runs.isFetchingNextPage ? (
					<LoaderCircle
						className="domain-spin"
						aria-hidden="true"
						data-icon="inline-start"
					/>
				) : null}
				{rows.length === 0 ? "Search older runs" : "Load more runs"}
			</Button>
		) : null;

	// A search can scan its whole budget without a match while older runs remain unread.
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

	const chips: FilterChip[] = [];
	if (search.queue !== undefined) {
		chips.push({
			key: "queue",
			label: "Queue",
			value: queueItems[search.queue] ?? search.queue,
			title: search.queue,
			mono: false,
			clearLabel: "Clear queue filter",
			onClear: () => setSearch({ queue: undefined }),
		});
	}
	if (search.state !== undefined) {
		chips.push({
			key: "state",
			label: "State",
			value: jobStateLabel(search.state),
			mono: false,
			clearLabel: "Clear state filter",
			onClear: () => setSearch({ state: undefined }),
		});
	}
	parsedSearch.fields.forEach((token, index) => {
		chips.push({
			// A query may repeat a token, so its slot is its identity.
			key: `field:${index}:${token.field}`,
			label: token.field,
			value: token.value,
			mono: true,
			clearLabel: `Clear ${token.field} filter`,
			onClear: () => {
				const next = withoutSearchField(search.q ?? "", index);
				setSearch({ q: next === "" ? undefined : next });
			},
		});
	});
	if (parsedSearch.text !== "") {
		chips.push({
			key: "text",
			label: "Search",
			value: parsedSearch.text,
			mono: false,
			clearLabel: "Clear search text",
			onClear: () => {
				const next = formatSearchQuery({
					fields: parsedSearch.fields,
					text: "",
				});
				setSearch({ q: next === "" ? undefined : next });
			},
		});
	}
	if (rangeLabel !== null) {
		chips.push({
			key: "time",
			label: "Time",
			value: rangeLabel,
			mono: false,
			clearLabel: "Clear time range",
			onClear: () => setSearch({ from: undefined, to: undefined }),
		});
	}

	return (
		<>
			<div className="domain-list__tools job-runs__tools">
				<InputGroup className="domain-search">
					<InputGroupInput
						ref={searchInput}
						value={box.term}
						placeholder="Search runs or field:value"
						aria-label="Search runs or field:value"
						aria-keyshortcuts="/"
						autoComplete="off"
						spellCheck={false}
						onChange={(event) => box.change(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter") box.submit();
						}}
					/>
					<InputGroupAddon>
						<Search aria-hidden="true" />
					</InputGroupAddon>
					{box.term === "" ? (
						<InputGroupAddon
							align="inline-end"
							className="studio-shortcut"
							aria-hidden="true"
						>
							<Kbd>/</Kbd>
						</InputGroupAddon>
					) : (
						<InputGroupAddon align="inline-end">
							<InputGroupButton
								size="icon-xs"
								aria-label="Clear search"
								onClick={() => {
									box.clear();
									// The button leaves with the term, so focus returns to the box.
									searchInput.current?.focus();
								}}
							>
								<X aria-hidden="true" />
							</InputGroupButton>
						</InputGroupAddon>
					)}
				</InputGroup>
				<div className="domain-list__group">
					<Select
						items={queueItems}
						value={search.queue ?? ALL}
						onValueChange={(next: unknown) => {
							const value = String(next);
							setSearch({ queue: value === ALL ? undefined : value });
						}}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label="Filter by queue"
						>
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
						onValueChange={(next: unknown) => {
							const value = String(next);
							setSearch({
								state:
									value === ALL ? undefined : jobListStateSchema.parse(value),
							});
						}}
					>
						<SelectTrigger
							className="domain-filter"
							aria-label="Filter by state"
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{Object.entries(stateItems).map(([value, label]) => (
								<SelectItem key={value} value={value}>
									{label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<Button
						variant="ghost"
						size="icon"
						className="domain-list__refresh"
						aria-label="Refresh"
						data-busy={refreshing}
						onClick={() => {
							setRefreshing(true);
							void Promise.all([runs.refetch(), activity.refetch()]).finally(
								() => setRefreshing(false),
							);
						}}
					>
						<RefreshCw size={14} aria-hidden="true" />
					</Button>
				</div>
				{queueSummary === undefined ? null : (
					<div className="job-runs__queue-actions">
						<QueueActionsMenu queue={queueSummary} size="default" />
					</div>
				)}
			</div>

			{chips.length === 0 ? null : (
				<div className="job-runs__chips">
					{chips.map((chip) => (
						<div
							key={chip.key}
							className="domain-chip-group domain-chip-group--filter"
						>
							<Badge
								variant="outline"
								className="domain-chip"
								title={`${chip.label}: ${chip.title ?? chip.value}`}
							>
								<span className="job-runs__chip-key">{`${chip.label}:`}</span>
								<span
									className={
										chip.mono
											? "domain-chip__value"
											: "domain-chip__value domain-chip__value--name"
									}
									translate="no"
								>
									{chip.value}
								</span>
							</Badge>
							<Button
								variant="ghost"
								size="icon-xs"
								aria-label={chip.clearLabel}
								onClick={() => {
									chip.onClear();
									// The chip leaves with its filter, so focus returns to the search box.
									searchInput.current?.focus();
								}}
							>
								<X size={13} aria-hidden="true" />
							</Button>
						</div>
					))}
					{chips.length < 2 ? null : (
						<Button
							variant="ghost"
							size="xs"
							onClick={() => {
								clearFilters();
								searchInput.current?.focus();
							}}
						>
							Clear all
						</Button>
					)}
				</div>
			)}

			<ActivitySection
				activity={activity}
				queue={search.queue}
				queueName={
					search.queue === undefined
						? undefined
						: (queueItems[search.queue] ?? search.queue)
				}
				state={search.state}
				searched={search.q !== undefined}
				range={{ from: search.from, to: search.to }}
				onSelect={(range) => setSearch(range)}
				onClear={() => setSearch({ from: undefined, to: undefined })}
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

			{/* Always mounted: a live region inserted along with its text is often not announced. */}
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
