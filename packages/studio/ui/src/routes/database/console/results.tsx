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

// The confirm sheet's statement list, reused under the error panel for the
// statements a dead run leaves behind: one statement-list surface, styled in
// one place, so the reader meets the same kind badge and the same sql block
// before a write runs and after a document dies.
import "./confirm.css";
import "./results.css";

/** Rows a skeleton stands in for, matching the explorer's page placeholder. */
const SKELETON_ROWS = 12;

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
}): ReactElement => {
	// A new run resets the selection to the first statement, but the strip
	// stays mounted with whatever sideways scroll the last run left — the
	// selected tab would sit off the pane's edge. Bring it back by moving
	// the strip's own scroll, never `scrollIntoView`, which would also move
	// the results track that clips (and can be scrolled) above it.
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
		// The strip owns its sideways scroll: ten statements' tabs are wider
		// than a narrow pane, and the page must not scroll with them.
		<div className="db-console__statements" ref={stripRef}>
			<Tabs
				value={selected}
				onValueChange={(next: unknown) => {
					if (typeof next === "number") onSelect(next);
				}}
			>
				<TabsList aria-label="Statements">
					{statements.map((statement, index) => {
						// The explorer's tabs carry words ("Data", "Structure");
						// these carry an ordinal, which on its own tells a screen
						// reader nothing. The name is the visible text first —
						// what a voice-control user says to press it — then the
						// statement's own first line and time, for ears only.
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

/**
 * The statements that had already answered when the run died mid-document —
 * the answer the panel's `cancelled` copy promises. Same three things the
 * confirm sheet shows before a write runs — kind, targets, exact text —
 * because "how far did it get" is the same question after the fact. A write
 * wears the kind the classifier parsed (`update`, not the generic `write`);
 * a read wears the kind its own results carry and has no targets to name.
 */
const PartialStatements = ({
	statements,
}: {
	statements: StatementResult[];
}): ReactElement => (
	// The list owns its scroll (`confirm.css`): the results track clips
	// rather than scrolls, and a document can hold up to nine answered
	// statements before the tenth that died.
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

/**
 * The telemetry row, in the explorer toolbar's idiom and classes: 12px
 * tabular monospace in the muted foreground.
 */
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
	// An empty grid would claim the statement returned a shape with nothing
	// in it. "No result set" is a different fact, and this is it. A `rows`
	// statement with no rows still renders the grid: its columns are real.
	if (emptyBody !== null) {
		return (
			<div className="db-console__empty">
				<p className="db-console__empty-title">No result set</p>
				<p className="db-console__empty-body">{emptyBody}</p>
			</div>
		);
	}

	// A plan whose payload did not parse falls through to the grid, which
	// shows the raw cell rather than nothing at all.
	if (plan !== null) return <ExplainTree nodes={plan} />;

	return (
		<>
			{notice === null ? null : (
				<p className="db-console__truncated">{notice}</p>
			)}
			{/* Keyed by statement so each tab measures its own column widths:
			    two statements can share column names but not their values. */}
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
	/**
	 * Any rejection the run came back with, not only the lane's own: the
	 * panel has copy for a dead connector, a stale token, a refused origin
	 * and a protocol mismatch, and this surface is the only one that shows
	 * them for a run — the app-wide mutation toast is off for it
	 * (`meta.surface` in lib/queries.ts).
	 */
	error: Error | null;
	running: boolean;
	/**
	 * The page's own news (a copied link, a refused clipboard). It rides this
	 * panel's status region rather than a second one, so the console has one
	 * live region and two messages never race for the reader's ear.
	 */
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
	// An index into `rows` as displayed, client sort included, so the sheet
	// opens on the row the reader pressed Enter on.
	const [activeRow, setActiveRow] = useState<number | null>(null);

	const statements = result === null ? [] : result.statements;
	// A run can come back shorter than the last one; clamping at render keeps
	// the strip inside the data without a state round-trip, the way the grid
	// clamps its active cell.
	const index =
		statements.length === 0 ? -1 : Math.min(selected, statements.length - 1);
	const statement = index < 0 ? null : (statements[index] ?? null);

	// A new run is a new set of statements, and a new statement is a new set
	// of columns: a sort naming a column this result does not have would
	// silently do nothing, and an open row would belong to another result.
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
	// The grid clips a long value to its column; the sheet is where the
	// whole of it is readable. A query result has no declared keys, and only
	// the types its values proved.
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
	// The console's one polite region, rendered in every branch at the same
	// position so it is the same node from the first paint: a region that
	// mounts with its text already inside is announced unreliably. The
	// page's notice wins while it is up; otherwise it says what the panel
	// below says when that is news — a capped page, no result set, or how
	// much came back. An error is the alert's to announce, not this one's.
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
		// A run that died mid-document carries the statements that had
		// already answered on the rejection itself, reads and writes in
		// document order; the panel's copy for `cancelled` promises them,
		// and every other mid-document death gets the same answer.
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
				// A plan is a tree and a statement with no columns is not a
				// table; neither has rows a csv could carry, so the menu is
				// shown disabled rather than hidden — a missing control reads
				// as an oversight, a disabled one as a decision.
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
				// The strip names statements by ordinal only when there is more
				// than one; a lone statement is simply the result.
				title={statements.length > 1 ? `Statement ${index + 1}` : "Result"}
				rowIndex={activeRow ?? 0}
				fields={fields}
			/>
		</div>
	);
};
