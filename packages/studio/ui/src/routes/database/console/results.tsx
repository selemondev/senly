import { Badge } from "@senly/ui/badge";
import { Skeleton } from "@senly/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@senly/ui/tabs";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";

import type {
	ExplainNode,
	QueryResult,
	StatementResult,
} from "../../../../../src/lanes/database/contract";
import { DataGrid } from "../../../components/data-grid";
import type {
	DataGridColumn,
	DataGridSort,
} from "../../../components/data-grid";
import { DatabaseLaneError } from "../../../lib/database-client";
import { DatabaseErrorPanel } from "../errors";
import { RowSheet } from "../row-sheet";
import type { RowField } from "../row-sheet";
import { ExplainTree } from "./explain-tree";
import { explainNodes } from "./explain-view";
import { ConsoleExportMenu } from "./export-menu";
import {
	consoleGridColumns,
	gridEmptyMessage,
	rowCountLabel,
	sortColumnIndex,
	sortRows,
	statementSummary,
	truncationBadge,
	truncationNotice,
} from "./results-view";

// Reuses the confirm sheet's statement-list styles for a dead run's finished statements.
import "./confirm.css";
import "./results.css";

/** Rows a skeleton stands in for, matching the explorer's page placeholder. */
const SKELETON_ROWS = 12;

/** Tabs only for 2+ statements, and one grid at a time, because each `DataGrid` owns a scroller and virtualizer. */
const StatementStrip = ({
	statements,
	selected,
	onSelect,
}: {
	statements: StatementResult[];
	selected: number;
	onSelect: (index: number) => void;
}): ReactElement => {
	// A new run selects the first tab but keeps the strip's old scroll, so bring the tab back into view.
	// Scroll the strip itself; `scrollIntoView` would also move the results track above it.
	const stripRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const strip = stripRef.current;
		const tab = strip?.querySelector('[role="tab"][aria-selected="true"]');
		if (
			strip === null ||
			strip === undefined ||
			tab === null ||
			tab === undefined
		)
			return;
		const inset = Number.parseFloat(getComputedStyle(strip).paddingInlineStart);
		const pane = strip.getBoundingClientRect();
		const box = tab.getBoundingClientRect();
		if (box.left < pane.left + inset) {
			strip.scrollLeft -= pane.left + inset - box.left;
		} else if (box.right > pane.right - inset) {
			strip.scrollLeft += box.right - (pane.right - inset);
		}
	}, [selected, statements]);

	return (
		<div className="db-console__statements" ref={stripRef}>
			<Tabs
				value={selected}
				onValueChange={(next: unknown) => {
					if (typeof next === "number") onSelect(next);
				}}
			>
				<TabsList aria-label="Statements">
					{statements.map((statement, index) => {
						// An ordinal alone tells a screen reader nothing, so the name adds the first line and time.
						const took = `${Math.round(statement.tookMs)}ms`;
						const summary = statementSummary(statement.sql);
						return (
							<TabsTrigger
								key={statement.index}
								value={index}
								title={`${summary} — ${rowCountLabel(statement)}, ${took}`}
							>
								{index + 1}{" "}
								<span className="db-console__tab-count">
									{statement.kind === "empty" ? "—" : rowCountLabel(statement)}
								</span>
								<span className="studio-visually-hidden">
									— statement {index + 1}: {summary}, {took}
								</span>
							</TabsTrigger>
						);
					})}
				</TabsList>
			</Tabs>
		</div>
	);
};

/** The statements that answered before the run died, shown like the confirm sheet's list. */
const PartialStatements = ({
	statements,
}: {
	statements: StatementResult[];
}): ReactElement => (
	// The list owns its scroll because the results track clips rather than scrolls.
	<ul className="console-confirm__statements">
		{statements.map((statement) => (
			<li className="console-confirm__statement" key={statement.index}>
				<div className="console-confirm__statement-head">
					<span
						className="console-confirm__kind"
						data-kind={statement.write?.kind ?? statement.kind}
					>
						{statement.write?.kind ?? statement.kind}
					</span>
					{statement.write === undefined ? null : (
						<span className="console-confirm__tables">
							{statement.write.tables.join(", ")}
						</span>
					)}
				</div>
				<pre className="console-confirm__sql" translate="no">
					<code>{statement.sql}</code>
				</pre>
			</li>
		))}
	</ul>
);

const ResultsBar = ({
	statement,
	rows,
	totalMs,
	statementCount,
	exportable,
}: {
	statement: StatementResult;
	rows: StatementResult["rows"];
	totalMs: number;
	statementCount: number;
	exportable: boolean;
}): ReactElement => {
	const badge = truncationBadge(statement);
	return (
		<div className="db-toolbar db-console__bar">
			<span className="db-toolbar__range">{rowCountLabel(statement)}</span>
			{badge === null ? null : (
				<Badge variant="outline" className="db-console__cap">
					{badge}
				</Badge>
			)}

			<div className="db-toolbar__spacer" />

			{/* The rows on screen, client sort included, so the file matches what the reader sees. */}
			<ConsoleExportMenu
				source={{ columns: statement.columns, rows }}
				statement={statement}
				disabled={!exportable}
			/>

			<span
				className="db-toolbar__took"
				title="Time this statement spent in the lane"
			>
				{Math.round(statement.tookMs)}ms
			</span>
			{/* A single statement's total would just repeat its own time. */}
			{statementCount > 1 ? (
				<span
					className="db-toolbar__took"
					title="Time the whole run spent in the lane"
				>
					{Math.round(totalMs)}ms total
				</span>
			) : null}
		</div>
	);
};

const StatementPanel = ({
	statement,
	plan,
	emptyBody,
	notice,
	columns,
	rows,
	sort,
	onSortChange,
	onRowActivate,
	running,
}: {
	statement: StatementResult;
	plan: ExplainNode[] | null;
	/** Why there is no result set, or `null` when the statement has one. */
	emptyBody: string | null;
	/** The cap notice for this statement, or `null` when it is whole. */
	notice: string | null;
	columns: DataGridColumn[];
	rows: StatementResult["rows"];
	sort: DataGridSort | null;
	onSortChange: (next: DataGridSort | null) => void;
	onRowActivate: (row: number) => void;
	running: boolean;
}): ReactElement => {
	// "No result set" is not an empty grid; a rows statement with no rows still renders its real columns.
	if (emptyBody !== null) {
		return (
			<div className="db-console__empty">
				<p className="db-console__empty-title">No result set</p>
				<p className="db-console__empty-body">{emptyBody}</p>
			</div>
		);
	}

	// A plan that didn't parse falls through to the grid, which shows the raw cell.
	if (plan !== null) return <ExplainTree nodes={plan} />;

	return (
		<>
			{notice === null ? null : (
				<p className="db-console__truncated">{notice}</p>
			)}
			{/* Keyed by statement so each tab measures its own column widths. */}
			<DataGrid
				key={statement.index}
				columns={columns}
				rows={rows}
				rowOffset={0}
				sort={sort}
				onSortChange={onSortChange}
				onRowActivate={onRowActivate}
				isFetching={running}
				emptyMessage={gridEmptyMessage(statement)}
			/>
		</>
	);
};

export type QueryResultsProps = {
	result: QueryResult | null;
	/** Any rejection, not only the lane's: the app-wide mutation toast is off for runs, so this panel shows them all. */
	error: Error | null;
	running: boolean;
	/** The page's own news, sent through this panel's status region so the console has one live region. */
	announcement?: string;
};

export const QueryResults = ({
	result,
	error,
	running,
	announcement = "",
}: QueryResultsProps): ReactElement => {
	const [selected, setSelected] = useState(0);
	const [sort, setSort] = useState<DataGridSort | null>(null);
	// An index into the displayed rows, client sort included.
	const [activeRow, setActiveRow] = useState<number | null>(null);

	const statements = result === null ? [] : result.statements;
	// Clamped at render because a run can return fewer statements than the last.
	const index =
		statements.length === 0 ? -1 : Math.min(selected, statements.length - 1);
	const statement = index < 0 ? null : (statements[index] ?? null);

	// A sort or open row from another result would silently mean nothing.
	useEffect(() => {
		setSelected(0);
		setSort(null);
		setActiveRow(null);
	}, [result]);
	useEffect(() => {
		setSort(null);
		setActiveRow(null);
	}, [index]);

	const plan = useMemo(
		() => (statement === null ? null : explainNodes(statement)),
		[statement],
	);
	const columns = useMemo(
		() =>
			statement === null
				? []
				: consoleGridColumns(statement.columns, statement.columnTypes ?? []),
		[statement],
	);
	// The header always offers sorting, so the console sorts the capped page itself; the notice says it's partial.
	const sortedAt = useMemo(
		() => sortColumnIndex(columns, sort),
		[columns, sort],
	);
	const rows = useMemo(() => {
		const source = statement === null ? [] : statement.rows;
		if (sort === null || sortedAt < 0) return source;
		return sortRows(source, sortedAt, sort.direction);
	}, [statement, sort, sortedAt]);
	const activeValues = activeRow === null ? undefined : rows[activeRow];
	const fields: RowField[] =
		activeValues === undefined
			? []
			: columns.map((column, at) => ({
					name: column.id,
					dataType: column.dataType,
					isPrimaryKey: false,
					value: activeValues[at] ?? null,
				}));

	const emptyBody =
		statement !== null &&
		(statement.kind === "empty" || statement.columns.length === 0)
			? `This statement returned no columns, so there is nothing to show. It ran in ${Math.round(statement.tookMs)}ms.`
			: null;
	const notice =
		statement === null || emptyBody !== null || plan !== null
			? null
			: truncationNotice(statement, sortedAt >= 0);
	// Rendered in every branch at the same spot, because a live region that mounts with text is announced unreliably.
	// Errors are the alert's to announce, not this region's.
	const status = (
		<p className="studio-visually-hidden" role="status">
			{announcement !== ""
				? announcement
				: error !== null || statement === null
					? ""
					: emptyBody !== null
						? `No result set. ${emptyBody}`
						: plan !== null
							? "Query plan ready."
							: (notice ?? `${rowCountLabel(statement)}.`)}
		</p>
	);

	if (error !== null) {
		// A mid-document death carries the statements that already answered on the rejection.
		const partials =
			error instanceof DatabaseLaneError ? error.statements : undefined;
		return (
			<div className="db-console__results">
				{status}
				<DatabaseErrorPanel error={error}>
					{partials === undefined || partials.length === 0 ? null : (
						<PartialStatements statements={partials} />
					)}
				</DatabaseErrorPanel>
			</div>
		);
	}

	if (statement === null) {
		return (
			<div className="db-console__results">
				{status}
				{running ? (
					<div className="db-console__skeleton" aria-busy="true">
						{Array.from({ length: SKELETON_ROWS }, (_unused, row) => (
							<Skeleton key={row} className="db-console__skeleton-row" />
						))}
					</div>
				) : (
					<p className="db-console__idle">
						{result === null
							? "Nothing has run yet. Results appear here."
							: "That run produced no statements."}
					</p>
				)}
			</div>
		);
	}

	return (
		<div className="db-console__results">
			{status}
			{statements.length > 1 ? (
				<StatementStrip
					statements={statements}
					selected={index}
					onSelect={setSelected}
				/>
			) : null}
			<ResultsBar
				statement={statement}
				rows={rows}
				totalMs={result === null ? 0 : result.totalMs}
				statementCount={statements.length}
				// A plan or a column-less statement has no rows to export; disabled, not hidden, so it reads as a decision.
				exportable={plan === null && statement.columns.length > 0}
			/>
			<StatementPanel
				statement={statement}
				plan={plan}
				emptyBody={emptyBody}
				notice={notice}
				columns={columns}
				rows={rows}
				sort={sort}
				onSortChange={setSort}
				onRowActivate={setActiveRow}
				running={running}
			/>
			<RowSheet
				open={activeValues !== undefined}
				onOpenChange={(next) => {
					if (!next) setActiveRow(null);
				}}
				title={statements.length > 1 ? `Statement ${index + 1}` : "Result"}
				rowIndex={activeRow ?? 0}
				fields={fields}
			/>
		</div>
	);
};
