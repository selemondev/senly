import { Badge } from "@senly/ui/react/badge";
import { useCopy } from "@senly/ui/react/copy-button";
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
	dataType: string | null;
	isPrimaryKey: boolean;
	nullable: boolean;
	foreignKey: { table: string; column: string } | null;
};

export type DataGridSort = { column: string; direction: "asc" | "desc" };

export type DataGridProps = {
	columns: DataGridColumn[];
	rows: CellValue[][];
	rowOffset: number;
	sort: DataGridSort | null;
	onSortChange: (next: DataGridSort | null) => void;
	onRowActivate?: (rowIndex: number) => void;
	isFetching: boolean;
	emptyMessage: string;
};

const ROW_HEIGHT = 32;
const HEADER_HEIGHT = 32;
const OVERSCAN = 12;
const DEFAULT_COLUMN_WIDTH = 180;
const MIN_COLUMN_WIDTH = 64;
const MAX_COLUMN_WIDTH = 1440;
const RESIZE_STEP = 24;

const GUTTER_DIGIT_WIDTH = 8;
const GUTTER_PADDING = 16;
const GUTTER_MIN_WIDTH = 40;

const headerTitle = (column: DataGridColumn): string => {
	const type = column.dataType === null ? "" : ` · ${column.dataType}`;
	return `${column.header}${type}${column.nullable ? "" : " · not null"}`;
};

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
	const [pinnedSizing, setPinnedSizing] = useState<ColumnSizingState>({});
	const [viewportWidth, setViewportWidth] = useState(0);
	const [active, setActive] = useState({ row: 0, column: 0 });
	const copy = useCopy();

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

	const gutterWidth = useMemo(() => {
		const digits = String(Math.max(rowOffset + rows.length, 1)).length;
		return Math.max(
			GUTTER_MIN_WIDTH,
			GUTTER_PADDING + digits * GUTTER_DIGIT_WIDTH,
		);
	}, [rowOffset, rows.length]);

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
		scrollMargin: HEADER_HEIGHT,
	});

	const activeRow =
		rows.length === 0 ? -1 : Math.min(active.row, rows.length - 1);
	const activeColumn =
		columns.length === 0 ? -1 : Math.min(active.column, columns.length - 1);

	useEffect(() => {
		setActive((current) => ({ ...current, row: 0 }));
	}, [rowOffset]);

	const tableRef = useRef(table);
	tableRef.current = table;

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

	const resetColumnSize = useCallback((columnId: string) => {
		setPinnedSizing((current) => {
			const next: ColumnSizingState = {};
			for (const [key, size] of Object.entries(current)) {
				if (key !== columnId) next[key] = size;
			}
			return next;
		});
	}, []);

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
			const column = columns[activeColumn];
			if (row === undefined || column === undefined) return;
			event.preventDefault();
			copy({
				text: cellToClipboardText(row[activeColumn] ?? null),
				subject: `${column.header} from row ${rowOffset + activeRow + 1}`,
			});
		}
	};

	return (
		<div
			className="senly-grid"
			ref={scrollRef}
			role="grid"
			tabIndex={0}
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
