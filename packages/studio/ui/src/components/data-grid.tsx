/**
 * The explorer's table surface: a dense, virtualized, keyboard-first grid.
 *
 * Purely presentational — every byte it shows arrives through props, and the
 * only state it owns is presentation state (column widths and the active
 * cell). Sorting and paging are the caller's business; the grid reports the
 * intent and re-renders whatever comes back.
 *
 * @tanstack/react-table owns the column model (sizing plus drag resizing) and
 * the core row model; @tanstack/react-virtual owns the row window.
 */
import { Badge } from "@senly/ui/badge";
import {
	columnResizingFeature,
	columnSizingFeature,
	coreFeatures,
	functionalUpdate,
	useTable,
} from "@tanstack/react-table";
import type { ColumnDef, ColumnSizingState } from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, ChevronsUpDown, Link2 } from "lucide-react";
import {
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactElement } from "react";

import type { CellValue } from "../../../src/lanes/database/contract";
import { cellToClipboardText, compactType } from "./cell-text";
import { CellValueView } from "./cell-value";
import { headerTypeFits, initialColumnWidth } from "./data-grid-width";

import "./data-grid.css";

export type DataGridColumn = {
	id: string;
	header: string;
	/**
	 * The physical type, or `null` where the surface has none to show. The
	 * explorer's `"unknown"` is a statement about its snapshot — that column
	 * is missing from it — and still paints; an arbitrary statement's column
	 * has no metadata at all, and a badge reading `unknown` on every column
	 * teaches the reader to ignore the one that means something.
	 */
	dataType: string | null;
	isPrimaryKey: boolean;
	nullable: boolean;
	foreignKey: { table: string; column: string } | null;
};

export type DataGridSort = { column: string; direction: "asc" | "desc" };

export type DataGridProps = {
	columns: DataGridColumn[];
	rows: CellValue[][];
	/** Absolute index of the first row, used for the gutter numbering. */
	rowOffset: number;
	sort: DataGridSort | null;
	onSortChange: (next: DataGridSort | null) => void;
	/** Enter or double click. `rowIndex` indexes `rows`, not the whole table. */
	onRowActivate?: (rowIndex: number) => void;
	isFetching: boolean;
	emptyMessage: string;
};

const ROW_HEIGHT = 32;
const HEADER_HEIGHT = 32;
const OVERSCAN = 12;
const DEFAULT_COLUMN_WIDTH = 180;
const MIN_COLUMN_WIDTH = 64;
/**
 * A ceiling for both a runaway drag and the width-fill below, which is why it
 * is a whole viewport wide rather than a column's worth: a two-column table
 * still has to reach the right edge of a 1440px window.
 */
const MAX_COLUMN_WIDTH = 1440;
/** One arrow press on a resize handle; the SQL console's divider steps the same. */
const RESIZE_STEP = 24;

/**
 * The gutter is sized to the widest number it will actually show: monospace
 * 12px advances 7.2px per digit, so 8px per digit plus the cell's own 16px of
 * padding leaves the count comfortably unclipped without stealing width from
 * the data on a small page.
 */
const GUTTER_DIGIT_WIDTH = 8;
const GUTTER_PADDING = 16;
const GUTTER_MIN_WIDTH = 40;

/**
 * `name · varchar(15) · not null`, with whatever the column cannot say left
 * out rather than spelled as a placeholder.
 */
const headerTitle = (column: DataGridColumn): string => {
	const type = column.dataType === null ? "" : ` · ${column.dataType}`;
	return `${column.header}${type}${column.nullable ? "" : " · not null"}`;
};

/**
 * Column widths for one layout pass: the user's own widths where they exist,
 * the content-measured width everywhere else, and any width left over in the
 * viewport handed to the columns the user has *not* sized — so the table fills
 * its container instead of stranding empty space past the last column, while
 * an explicit resize is never quietly overruled. When every column is
 * user-sized the slack is shared by all of them, since leaving a gap would be
 * worse than stretching widths nobody can otherwise reach.
 *
 * Wider-than-viewport tables get no fill at all: `spare` is negative and the
 * grid scrolls horizontally.
 */
const layoutWidths = (
	columns: DataGridColumn[],
	pinned: ColumnSizingState,
	available: number,
	initial: Record<string, number>,
): ColumnSizingState => {
	const widths = columns.map((column) =>
		Math.min(
			Math.max(
				pinned[column.id] ?? initial[column.id] ?? DEFAULT_COLUMN_WIDTH,
				MIN_COLUMN_WIDTH,
			),
			MAX_COLUMN_WIDTH,
		),
	);
	const total = widths.reduce((sum, width) => sum + width, 0);
	let spare = Math.floor(available - total);

	const flexible: number[] = [];
	const everyColumn: number[] = [];
	for (let index = 0; index < widths.length; index += 1) {
		everyColumn.push(index);
		if (pinned[columns[index]?.id ?? ""] === undefined) flexible.push(index);
	}
	// Hand out the slack in equal shares and re-share whatever a column at its
	// ceiling could not take, so the last pixels land somewhere and the loop
	// always ends: every pass either spends slack or shrinks the pool.
	let pool = flexible.length > 0 ? flexible : everyColumn;
	while (spare > 0 && pool.length > 0) {
		const share = Math.max(1, Math.floor(spare / pool.length));
		const next: number[] = [];
		for (const index of pool) {
			const width = widths[index] ?? 0;
			const take = Math.min(MAX_COLUMN_WIDTH - width, share, spare);
			widths[index] = width + take;
			spare -= take;
			if (width + take < MAX_COLUMN_WIDTH) next.push(index);
		}
		pool = next;
	}

	const sizing: ColumnSizingState = {};
	columns.forEach((column, index) => {
		sizing[column.id] =
			widths[index] ?? initial[column.id] ?? DEFAULT_COLUMN_WIDTH;
	});
	return sizing;
};

type GridRow = CellValue[];

/**
 * Only what the grid actually uses: the core table/row/header model plus the
 * two sizing features. Anything else (filtering, pagination, selection) is
 * served by the lane, so registering it would only cost state and renders.
 */
const gridFeatures = {
	...coreFeatures,
	columnSizingFeature,
	columnResizingFeature,
};

type GridFeatures = typeof gridFeatures;

export const DataGrid = ({
	columns,
	rows,
	rowOffset,
	sort,
	onSortChange,
	onRowActivate,
	isFetching,
	emptyMessage,
}: DataGridProps): ReactElement => {
	const gridId = useId();
	const scrollRef = useRef<HTMLDivElement>(null);
	// Only what the user actually dragged. Everything else is laid out, so a
	// container resize can reflow the table without forgetting an explicit
	// width or inventing one for a column nobody touched.
	const [pinnedSizing, setPinnedSizing] = useState<ColumnSizingState>({});
	const [viewportWidth, setViewportWidth] = useState(0);
	const [active, setActive] = useState({ row: 0, column: 0 });

	// The fill is measured, never assumed: a window resize or a sidebar
	// collapse changes the container without changing a prop.
	useEffect(() => {
		const element = scrollRef.current;
		if (element === null) return;
		setViewportWidth(element.clientWidth);
		const observer = new ResizeObserver(() => {
			setViewportWidth(element.clientWidth);
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, []);

	// The last number this page will paint decides the gutter's width.
	const gutterWidth = useMemo(() => {
		const digits = String(Math.max(rowOffset + rows.length, 1)).length;
		return Math.max(
			GUTTER_MIN_WIDTH,
			GUTTER_PADDING + digits * GUTTER_DIGIT_WIDTH,
		);
	}, [rowOffset, rows.length]);

	// Measured once per column set from the rows first shown with it, so paging
	// or refetching never makes the columns jump. A ref keyed by the column ids
	// holds the result across renders.
	const columnsKey = columns.map((column) => column.id).join("\u0000");
	const widthCache = useRef<{
		key: string;
		widths: Record<string, number>;
	} | null>(null);
	if (widthCache.current?.key !== columnsKey) {
		widthCache.current = {
			key: columnsKey,
			widths: Object.fromEntries(
				columns.map((column, index) => [
					column.id,
					initialColumnWidth(
						column,
						rows
							.slice(0, 50)
							.map((row) => cellToClipboardText(row[index] ?? null)),
					),
				]),
			),
		};
	}
	const initialWidths = widthCache.current.widths;

	const columnSizing = useMemo(
		() =>
			layoutWidths(
				columns,
				pinnedSizing,
				viewportWidth - gutterWidth,
				initialWidths,
			),
		[columns, pinnedSizing, viewportWidth, gutterWidth, initialWidths],
	);

	const columnDefs = useMemo<ColumnDef<GridFeatures, GridRow>[]>(
		() =>
			columns.map((column, index) => ({
				id: column.id,
				header: column.header,
				accessorFn: (row: GridRow) => row[index] ?? null,
			})),
		[columns],
	);

	const table = useTable<GridFeatures, GridRow>({
		features: gridFeatures,
		data: rows,
		columns: columnDefs,
		defaultColumn: {
			size: DEFAULT_COLUMN_WIDTH,
			minSize: MIN_COLUMN_WIDTH,
			maxSize: MAX_COLUMN_WIDTH,
		},
		state: { columnSizing },
		// A drag reports the whole map; the one width that moved is the one the
		// user chose, so that is all this keeps. The rest stays laid out.
		onColumnSizingChange: (updater) => {
			const next = functionalUpdate(updater, columnSizing);
			setPinnedSizing((current) => {
				const merged = { ...current };
				for (const [id, width] of Object.entries(next)) {
					if (columnSizing[id] !== width) merged[id] = width;
				}
				return merged;
			});
		},
		columnResizeMode: "onChange",
		enableColumnResizing: true,
		getRowId: (_row, index) => String(rowOffset + index),
	});

	const headers = table.getFlatHeaders();
	const leafColumns = table.getAllLeafColumns();
	const bodyRows = table.getCoreRowModel().rows;
	const contentWidth = gutterWidth + table.getTotalSize();

	const virtualizer = useVirtualizer({
		count: rows.length,
		getScrollElement: () => scrollRef.current,
		estimateSize: () => ROW_HEIGHT,
		overscan: OVERSCAN,
		// The header row is sticky but still occupies flow space at the top of
		// the scroll content, so the row window starts one header down.
		scrollMargin: HEADER_HEIGHT,
	});

	// A page can be shorter than the previous one; clamping at render keeps the
	// active cell inside the data without a state round-trip.
	const activeRow =
		rows.length === 0 ? -1 : Math.min(active.row, rows.length - 1);
	const activeColumn =
		columns.length === 0 ? -1 : Math.min(active.column, columns.length - 1);

	// A new page is a new set of rows: start at the top of it.
	useEffect(() => {
		setActive((current) => ({ ...current, row: 0 }));
	}, [rowOffset]);

	// The table instance is read through a ref so this effect depends on the
	// active cell and the gutter's measured width alone: re-running it on every
	// render would drag the viewport back to the active cell whenever the
	// caller re-rendered mid-scroll.
	const tableRef = useRef(table);
	tableRef.current = table;

	// Keep the active cell on screen. Both axes are scrolled by hand because
	// the sticky header and sticky gutter occlude the container's own edges.
	useEffect(() => {
		const element = scrollRef.current;
		if (element === null || activeRow < 0) return;

		const rowTop = HEADER_HEIGHT + activeRow * ROW_HEIGHT;
		if (rowTop - HEADER_HEIGHT < element.scrollTop) {
			element.scrollTop = rowTop - HEADER_HEIGHT;
		} else if (rowTop + ROW_HEIGHT > element.scrollTop + element.clientHeight) {
			element.scrollTop = rowTop + ROW_HEIGHT - element.clientHeight;
		}

		if (activeColumn < 0) return;
		const column = tableRef.current.getAllLeafColumns()[activeColumn];
		if (column === undefined) return;
		const columnStart = column.getStart();
		const columnEnd = gutterWidth + columnStart + column.getSize();
		if (columnStart < element.scrollLeft) {
			element.scrollLeft = columnStart;
		} else if (columnEnd > element.scrollLeft + element.clientWidth) {
			element.scrollLeft = columnEnd - element.clientWidth;
		}
	}, [activeRow, activeColumn, gutterWidth]);

	const cycleSort = useCallback(
		(columnId: string) => {
			if (sort === null || sort.column !== columnId) {
				onSortChange({ column: columnId, direction: "asc" });
				return;
			}
			if (sort.direction === "asc") {
				onSortChange({ column: columnId, direction: "desc" });
				return;
			}
			onSortChange(null);
		},
		[onSortChange, sort],
	);

	// Double clicking the handle (or Enter on it) drops the column back into
	// the layout; removing the entry (rather than writing a width) keeps the
	// state a record of what the user actually resized, so the column takes
	// its share of the container's slack again.
	const resetColumnSize = useCallback((columnId: string) => {
		setPinnedSizing((current) => {
			const next: ColumnSizingState = {};
			for (const [key, size] of Object.entries(current)) {
				if (key !== columnId) next[key] = size;
			}
			return next;
		});
	}, []);

	// The keyboard's drag: a width written through the same sizing path the
	// pointer uses, so it is pinned exactly as a dragged one is. The keys it
	// answers stop here: an arrow that resized a column is not also a scroll
	// or a shortcut for anything above the grid.
	const handleResizeKey = (
		event: ReactKeyboardEvent<HTMLSpanElement>,
		columnId: string,
		width: number,
	): void => {
		let next: number;
		if (event.key === "ArrowLeft") next = width - RESIZE_STEP;
		else if (event.key === "ArrowRight") next = width + RESIZE_STEP;
		else if (event.key === "Enter") {
			event.preventDefault();
			event.stopPropagation();
			resetColumnSize(columnId);
			return;
		} else return;
		event.preventDefault();
		event.stopPropagation();
		const clamped = Math.min(
			Math.max(Math.round(next), MIN_COLUMN_WIDTH),
			MAX_COLUMN_WIDTH,
		);
		table.setColumnSizing((current) => ({ ...current, [columnId]: clamped }));
	};

	const activeCellId =
		activeRow < 0 || activeColumn < 0
			? undefined
			: `${gridId}-cell-${activeRow}-${activeColumn}`;

	const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
		// The header's sort buttons and resize handles are tab stops of their
		// own and answer their own keys; the grid only answers for keys aimed
		// at the grid itself.
		if (event.target !== event.currentTarget) return;
		if (rows.length === 0 || columns.length === 0) return;

		const lastRow = rows.length - 1;
		const lastColumn = columns.length - 1;
		const viewport = Math.max(
			1,
			Math.floor(
				((scrollRef.current?.clientHeight ?? ROW_HEIGHT * 10) - HEADER_HEIGHT) /
					ROW_HEIGHT,
			) - 1,
		);
		const moveTo = (row: number, column: number): void => {
			event.preventDefault();
			setActive({
				row: Math.min(Math.max(row, 0), lastRow),
				column: Math.min(Math.max(column, 0), lastColumn),
			});
		};

		switch (event.key) {
			case "ArrowDown":
				moveTo(activeRow + 1, activeColumn);
				return;
			case "ArrowUp":
				moveTo(activeRow - 1, activeColumn);
				return;
			case "ArrowRight":
				moveTo(activeRow, activeColumn + 1);
				return;
			case "ArrowLeft":
				moveTo(activeRow, activeColumn - 1);
				return;
			case "Home":
				moveTo(activeRow, 0);
				return;
			case "End":
				moveTo(activeRow, lastColumn);
				return;
			case "PageDown":
				moveTo(activeRow + viewport, activeColumn);
				return;
			case "PageUp":
				moveTo(activeRow - viewport, activeColumn);
				return;
			case "Enter":
				event.preventDefault();
				onRowActivate?.(activeRow);
				return;
			case " ": {
				// JSON cells are not tab stops; Space on the active cell opens one.
				const cell =
					activeCellId === undefined
						? null
						: document.getElementById(activeCellId);
				const trigger = cell?.querySelector<HTMLElement>("[data-cell-popover]");
				if (trigger === null || trigger === undefined) return;
				event.preventDefault();
				trigger.click();
				return;
			}
			default:
				break;
		}

		if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "c") {
			const row = rows[activeRow];
			if (row === undefined) return;
			event.preventDefault();
			void navigator.clipboard?.writeText(
				cellToClipboardText(row[activeColumn] ?? null),
			);
		}
	};

	return (
		<div
			className="senly-grid"
			ref={scrollRef}
			role="grid"
			tabIndex={0}
			// The page window is all the grid knows: the row total lives in a
			// separate count request, so ARIA's "unknown" is the honest answer.
			aria-rowcount={-1}
			aria-colcount={columns.length + 1}
			aria-busy={isFetching}
			aria-activedescendant={activeCellId}
			data-fetching={isFetching ? "true" : undefined}
			onKeyDown={handleKeyDown}
		>
			<div
				className="senly-grid__head"
				role="rowgroup"
				style={{ width: contentWidth }}
			>
				<div
					className="senly-grid__row senly-grid__row--head"
					role="row"
					aria-rowindex={1}
				>
					<div
						className="senly-grid__gutter senly-grid__gutter--head"
						role="columnheader"
						aria-colindex={1}
						title="Row number"
						style={{ width: gutterWidth }}
					>
						#
					</div>
					{headers.map((header, index) => {
						const meta = columns[index];
						if (meta === undefined) return null;
						const sorted = sort?.column === meta.id ? sort.direction : null;
						return (
							<div
								key={header.id}
								className="senly-grid__cell senly-grid__cell--head"
								role="columnheader"
								aria-colindex={index + 2}
								aria-sort={
									sorted === "asc"
										? "ascending"
										: sorted === "desc"
											? "descending"
											: "none"
								}
								style={{ width: header.getSize() }}
								data-resizing={
									header.column.getIsResizing() ? "true" : undefined
								}
							>
								<button
									type="button"
									className="senly-grid__head-button"
									onClick={() => cycleSort(meta.id)}
									title={headerTitle(meta)}
								>
									<span className="senly-grid__head-name" translate="no">
										{meta.header}
									</span>
									{/* The physical type reads as part of the label, the way a
									    schema line does: `name varchar(15)`. The tooltip above
									    still carries the type as postgres spells it, which is
									    all a column too narrow for the label shows. */}
									{meta.dataType === null ||
									!headerTypeFits(meta, header.getSize()) ? null : (
										<span className="senly-grid__head-type">
											{compactType(meta.dataType)}
										</span>
									)}
									{meta.isPrimaryKey ? (
										<Badge
											variant="secondary"
											className="senly-grid__flag"
											title="Primary key"
										>
											PK
										</Badge>
									) : null}
									{meta.foreignKey === null ? null : (
										<Badge
											variant="secondary"
											className="senly-grid__flag"
											title={`References ${meta.foreignKey.table}.${meta.foreignKey.column}`}
										>
											<Link2 aria-hidden="true" />
										</Badge>
									)}
									<span
										className="senly-grid__sort"
										data-active={sorted === null ? undefined : "true"}
									>
										{sorted === "asc" ? (
											<ArrowUp
												className="senly-grid__icon"
												aria-hidden="true"
											/>
										) : sorted === "desc" ? (
											<ArrowDown
												className="senly-grid__icon"
												aria-hidden="true"
											/>
										) : (
											<ChevronsUpDown
												className="senly-grid__icon"
												aria-hidden="true"
											/>
										)}
									</span>
								</button>
								{/* A vertical rule between two columns, moved along the
								    row: Left narrows the column, Right widens it. */}
								<span
									className="senly-grid__resizer"
									role="separator"
									aria-orientation="vertical"
									aria-label={`Resize ${meta.header}`}
									aria-valuenow={Math.round(header.getSize())}
									aria-valuemin={MIN_COLUMN_WIDTH}
									aria-valuemax={MAX_COLUMN_WIDTH}
									tabIndex={0}
									onMouseDown={header.getResizeHandler()}
									onTouchStart={header.getResizeHandler()}
									onDoubleClick={() => resetColumnSize(meta.id)}
									onKeyDown={(event) =>
										handleResizeKey(event, meta.id, header.getSize())
									}
								/>
							</div>
						);
					})}
				</div>
				{isFetching ? (
					<div className="senly-grid__busy" aria-hidden="true" />
				) : null}
			</div>

			<div
				className="senly-grid__body"
				role="rowgroup"
				style={{ height: virtualizer.getTotalSize(), width: contentWidth }}
			>
				{rows.length === 0 ? (
					<div className="senly-grid__empty" role="row" aria-rowindex={2}>
						<div role="gridcell" aria-colindex={1}>
							{emptyMessage}
						</div>
					</div>
				) : null}
				{virtualizer.getVirtualItems().map((virtualRow) => {
					const row = bodyRows[virtualRow.index];
					if (row === undefined) return null;
					const values = row.original;
					const isActiveRow = virtualRow.index === activeRow;
					return (
						<div
							key={row.id}
							className="senly-grid__row"
							role="row"
							// Row 1 is the header, so the data rows start at 2.
							aria-rowindex={rowOffset + virtualRow.index + 2}
							data-active={isActiveRow ? "true" : undefined}
							style={{
								height: ROW_HEIGHT,
								transform: `translateY(${virtualRow.start - HEADER_HEIGHT}px)`,
							}}
							onDoubleClick={() => onRowActivate?.(virtualRow.index)}
						>
							<div
								className="senly-grid__gutter"
								role="rowheader"
								aria-colindex={1}
								style={{ width: gutterWidth }}
							>
								{rowOffset + virtualRow.index + 1}
							</div>
							{columns.map((meta, index) => (
								<div
									key={meta.id}
									id={`${gridId}-cell-${virtualRow.index}-${index}`}
									className="senly-grid__cell"
									role="gridcell"
									aria-colindex={index + 2}
									data-active={
										isActiveRow && index === activeColumn ? "true" : undefined
									}
									style={{
										width:
											leafColumns[index]?.getSize() ?? DEFAULT_COLUMN_WIDTH,
									}}
									onMouseDown={() => {
										setActive({ row: virtualRow.index, column: index });
									}}
								>
									<CellValueView
										value={values[index] ?? null}
										dataType={meta.dataType}
										// A value that points at another row is a handle, not
										// prose: the pill says so before the tooltip does.
										variant={meta.foreignKey === null ? "plain" : "reference"}
									/>
								</div>
							))}
						</div>
					);
				})}
			</div>
		</div>
	);
};
