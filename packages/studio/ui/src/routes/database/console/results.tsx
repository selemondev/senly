/**
 * The console's answer surface: which statement you are looking at, what it
 * returned, how long it took, and — while the run is going — the button that
 * stops it.
 *
 * Every rule is in `results-view.ts`. What is left here is wiring plus the
 * three states a grid cannot express: a statement with no result set, a plan
 * (which is a tree, not a table), and a run that has not answered yet.
 */
import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import { Skeleton } from "@senly/ui/skeleton";
import { CircleStop } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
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
import { DatabaseErrorPanel } from "../errors";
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

import "./results.css";

/** Rows a skeleton stands in for, matching the explorer's page placeholder. */
const SKELETON_ROWS = 12;

const CancelButton = ({ onCancel }: { onCancel: () => void }): ReactElement => (
	<Button
		variant="outline"
		size="xs"
		className="db-console__cancel"
		title="Stop this run on the connector"
		onClick={onCancel}
	>
		<CircleStop size={12} aria-hidden="true" />
		Cancel
	</Button>
);

/**
 * One tab per statement, and only when there is more than one: a selector
 * over a set of one is chrome the common case should not pay for. Six tabs
 * answer "did they all come back" without a click, which a picker cannot, and
 * six grids cannot afford — `DataGrid` owns a scroll container, a
 * `ResizeObserver` and a virtualizer that each assume the whole viewport.
 */
const StatementStrip = ({
	statements,
	selected,
	onSelect,
}: {
	statements: StatementResult[];
	selected: number;
	onSelect: (index: number) => void;
}): ReactElement => (
	<nav className="db-tabs db-console__statements" aria-label="Statements">
		{statements.map((statement, index) => {
			// The explorer's tabs carry words ("Data", "Structure"); these
			// carry an ordinal, which on its own tells a screen reader
			// nothing and never says which one is showing. The label spends
			// the statement's own first line instead, and `aria-current`
			// says which.
			const detail = `${statementSummary(statement.sql)} — ${rowCountLabel(statement)}, ${Math.round(statement.tookMs)}ms`;
			return (
				<Button
					key={statement.index}
					variant="ghost"
					size="xs"
					className="db-tabs__tab"
					data-active={index === selected}
					aria-current={index === selected ? "true" : undefined}
					aria-label={`Statement ${index + 1}: ${detail}`}
					title={detail}
					onClick={() => onSelect(index)}
				>
					{index + 1}
					<span className="db-console__tab-count">
						{statement.kind === "empty" ? "—" : rowCountLabel(statement)}
					</span>
				</Button>
			);
		})}
	</nav>
);

/**
 * The telemetry row the spec calls the results bar. The display idiom is the
 * explorer toolbar's, classes included: 12px tabular monospace in the muted
 * foreground (database.css:385-398).
 */
const ResultsBar = ({
	statement,
	rows,
	totalMs,
	statementCount,
	exportable,
	running,
	onCancel,
}: {
	statement: StatementResult;
	rows: StatementResult["rows"];
	totalMs: number;
	statementCount: number;
	exportable: boolean;
	running: boolean;
	onCancel: () => void;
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

			{running ? <CancelButton onCancel={onCancel} /> : null}

			{/* The rows handed over are the ones on screen, client sort included,
			    so the file matches what the reader is looking at. */}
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
			{/* One statement's total restates its own time; only a multi-statement
			    run has a second number worth printing. */}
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
	columns,
	rows,
	sorted,
	sort,
	onSortChange,
	running,
}: {
	statement: StatementResult;
	plan: ExplainNode[] | null;
	columns: DataGridColumn[];
	rows: StatementResult["rows"];
	/** Whether `rows` were reordered here, which the cap notice must say. */
	sorted: boolean;
	sort: DataGridSort | null;
	onSortChange: (next: DataGridSort | null) => void;
	running: boolean;
}): ReactElement => {
	// An empty grid would claim the statement returned a shape with nothing
	// in it. "No result set" is a different fact, and this is it. A `rows`
	// statement with no rows still renders the grid: its columns are real.
	if (statement.kind === "empty" || statement.columns.length === 0) {
		return (
			<div className="db-console__empty" role="status">
				<p className="db-console__empty-title">No result set</p>
				<p className="db-console__empty-body">
					This statement returned no columns, so there is nothing to show. It
					ran in {Math.round(statement.tookMs)}ms.
				</p>
			</div>
		);
	}

	// A plan whose payload did not parse falls through to the grid, which
	// shows the raw cell rather than nothing at all.
	if (plan !== null) return <ExplainTree nodes={plan} />;

	const notice = truncationNotice(statement, sorted);

	return (
		<>
			{notice === null ? null : (
				<p className="db-console__truncated" role="status">
					{notice}
				</p>
			)}
			<DataGrid
				columns={columns}
				rows={rows}
				rowOffset={0}
				sort={sort}
				onSortChange={onSortChange}
				isFetching={running}
				emptyMessage={gridEmptyMessage(statement)}
			/>
		</>
	);
};

export type QueryResultsProps = {
	result: QueryResult | null;
	/**
	 * Any rejection the run came back with, not only the lane's own: the
	 * panel has copy for a dead connector, a stale token, a refused origin
	 * and a protocol mismatch, and this surface is the only one that shows
	 * them for a run — the app-wide mutation toast is off for it
	 * (`meta.surface` in lib/queries.ts).
	 */
	error: Error | null;
	running: boolean;
	onCancel: () => void;
};

export const QueryResults = ({
	result,
	error,
	running,
	onCancel,
}: QueryResultsProps): ReactElement => {
	const [selected, setSelected] = useState(0);
	const [sort, setSort] = useState<DataGridSort | null>(null);

	const statements = result === null ? [] : result.statements;
	// A run can come back shorter than the last one; clamping at render keeps
	// the strip inside the data without a state round-trip, the way the grid
	// clamps its active cell (data-grid.tsx:258-261).
	const index =
		statements.length === 0 ? -1 : Math.min(selected, statements.length - 1);
	const statement = index < 0 ? null : (statements[index] ?? null);

	// A new run is a new set of statements, and a new statement is a new set
	// of columns: a sort naming a column this result does not have would
	// silently do nothing.
	useEffect(() => {
		setSelected(0);
		setSort(null);
	}, [result]);
	useEffect(() => {
		setSort(null);
	}, [index]);

	const plan = useMemo(
		() => (statement === null ? null : explainNodes(statement)),
		[statement],
	);
	const columns = useMemo(
		() => consoleGridColumns(statement === null ? [] : statement.columns),
		[statement],
	);
	// The grid's header always offers the sort affordance and `cycleSort`
	// fires on every click, so a sort the console ignored would be a lie. The
	// page is materialised and capped, so sorting it here is the whole answer
	// the client has — and the notice above the grid says exactly that.
	const sortedAt = useMemo(
		() => sortColumnIndex(columns, sort),
		[columns, sort],
	);
	const rows = useMemo(() => {
		const source = statement === null ? [] : statement.rows;
		if (sort === null || sortedAt < 0) return source;
		return sortRows(source, sortedAt, sort.direction);
	}, [statement, sort, sortedAt]);

	if (error !== null) {
		return (
			<div className="db-console__results">
				<DatabaseErrorPanel error={error} />
			</div>
		);
	}

	if (statement === null) {
		return (
			<div className="db-console__results">
				{running ? (
					<>
						<div className="db-toolbar db-console__bar">
							<div className="db-toolbar__spacer" />
							<CancelButton onCancel={onCancel} />
						</div>
						<div className="db-console__skeleton" aria-busy="true">
							{Array.from({ length: SKELETON_ROWS }, (_unused, row) => (
								<Skeleton key={row} className="db-console__skeleton-row" />
							))}
						</div>
					</>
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
				// A plan is a tree and a statement with no columns is not a
				// table; neither has rows a csv could carry, so the menu is
				// shown disabled rather than hidden — a missing control reads
				// as an oversight, a disabled one as a decision.
				exportable={plan === null && statement.columns.length > 0}
				running={running}
				onCancel={onCancel}
			/>
			<StatementPanel
				statement={statement}
				plan={plan}
				columns={columns}
				rows={rows}
				sorted={sortedAt >= 0}
				sort={sort}
				onSortChange={setSort}
				running={running}
			/>
		</div>
	);
};
