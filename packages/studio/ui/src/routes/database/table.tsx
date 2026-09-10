import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { Skeleton } from "@senly/ui/skeleton";
import { getRouteApi } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, RefreshCw, Sigma } from "lucide-react";
import { useMemo, useState } from "react";
import type { ReactElement } from "react";

import type {
	RowFilter,
	TableMeta,
} from "../../../../src/lanes/database/contract";
import { DataGrid } from "../../components/data-grid";
import type { DataGridColumn, DataGridSort } from "../../components/data-grid";
import { DatabaseLaneError } from "../../lib/database-client";
import {
	useSchemaSnapshot,
	useTableRowCount,
	useTableRows,
} from "../../lib/queries";
import { useDatabaseClient } from "./client";

import "./database.css";
import { DatabaseErrorPanel } from "./errors";
import { FilterBar } from "./filter-bar";
import { RowSheet } from "./row-sheet";
import type { RowField } from "./row-sheet";
import { encodeFilter, PAGE_SIZES, rowsQueryFromSearch } from "./search";
import type { TableSearch } from "./search";

const route = getRouteApi("/database/$table");

const EXACT_COUNT = new Intl.NumberFormat();

/** Rows a skeleton stands in for, so the grid area keeps its height. */
const SKELETON_ROWS = 12;

/**
 * A composite foreign key contributes one entry per position, so the grid can
 * label each participating column with the column it actually points at.
 */
const foreignKeysByColumn = (
	meta: TableMeta | null,
): Record<string, { table: string; column: string }> => {
	const byColumn: Record<string, { table: string; column: string }> = {};
	if (meta === null) return byColumn;
	for (const key of meta.foreignKeys) {
		for (let index = 0; index < key.columns.length; index++) {
			const column = key.columns[index];
			const referenced = key.referencedColumns[index];
			if (column === undefined || referenced === undefined) continue;
			byColumn[column] = { table: key.referencedTable, column: referenced };
		}
	}
	return byColumn;
};

export const DatabaseTablePage = (): ReactElement => {
	const { table } = route.useParams();
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const client = useDatabaseClient();

	const snapshot = useSchemaSnapshot(client);
	const query = useMemo(
		() => rowsQueryFromSearch(table, search),
		[table, search],
	);
	const rows = useTableRows(client, query);

	// The exact count is pinned to the filters it was asked for: changing
	// them silently retires the number instead of showing a stale total.
	const countKey = `${query.schema}.${query.table}|${query.filters.map(encodeFilter).join("&")}`;
	const [countFor, setCountFor] = useState<string | null>(null);
	const count = useTableRowCount(client, query, countFor === countKey);

	const [activeRow, setActiveRow] = useState<number | null>(null);

	const meta =
		snapshot.data?.tables.find(
			(candidate) =>
				candidate.name === table && candidate.schema === search.schema,
		) ?? null;

	const setSearch = (patch: Partial<TableSearch>): void => {
		// `replace` keeps the URL shareable without turning every sort click
		// into a history entry the back button has to walk out of.
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	const page = rows.data;
	const columnNames =
		page?.columns ?? meta?.columns.map((column) => column.name) ?? [];
	const columnsByName: Record<string, TableMeta["columns"][number]> = {};
	for (const column of meta?.columns ?? []) columnsByName[column.name] = column;
	const foreignKeys = foreignKeysByColumn(meta);

	const gridColumns: DataGridColumn[] = columnNames.map((name) => {
		const column = columnsByName[name];
		return {
			id: name,
			header: name,
			dataType: column?.dataType ?? "unknown",
			isPrimaryKey: column?.isPrimaryKey ?? false,
			nullable: column?.nullable ?? true,
			foreignKey: foreignKeys[name] ?? null,
		};
	});

	const sort: DataGridSort | null =
		query.sort === undefined
			? null
			: { column: query.sort.column, direction: query.sort.direction };

	const pageRows = page?.rows ?? [];
	const exact = count.data?.count;
	const activeValues = activeRow === null ? undefined : pageRows[activeRow];
	const fields: RowField[] =
		activeValues === undefined
			? []
			: columnNames.map((name, index) => ({
					name,
					dataType: columnsByName[name]?.dataType ?? "unknown",
					isPrimaryKey: columnsByName[name]?.isPrimaryKey ?? false,
					value: activeValues[index] ?? null,
				}));

	if (snapshot.data !== undefined && meta === null) {
		return (
			<DatabaseErrorPanel
				error={
					new DatabaseLaneError(
						"unknown_table",
						`${search.schema}.${table} is not in the connector's snapshot.`,
						404,
					)
				}
				onRetry={() => {
					void snapshot.refetch();
				}}
			/>
		);
	}

	return (
		<div className="db-table">
			<header className="db-table__head">
				<h1 className="db-table__title">{table}</h1>
				{search.schema === "public" ? null : (
					<Badge variant="outline">{search.schema}</Badge>
				)}
				{meta?.senlyOwned === true ? (
					<Badge variant="secondary">senly</Badge>
				) : null}
				<span className="db-table__facts">
					{gridColumns.length} columns
					{meta?.approximateRowCount === null ||
					meta?.approximateRowCount === undefined
						? ""
						: ` · ~${EXACT_COUNT.format(meta.approximateRowCount)} rows`}
				</span>
				<div className="db-table__spacer" />
				<Button
					variant="outline"
					size="sm"
					disabled={rows.isFetching}
					onClick={() => {
						void rows.refetch();
					}}
				>
					<RefreshCw size={14} aria-hidden="true" />
					Refresh
				</Button>
			</header>

			<FilterBar
				// Remounting per table resets the draft filter to that table's
				// own columns without an effect chasing the change.
				key={`${search.schema}.${table}`}
				columns={meta?.columns ?? []}
				filters={query.filters}
				onChange={(next: RowFilter[]) =>
					setSearch({ filter: next.map(encodeFilter), offset: 0 })
				}
			/>

			{rows.error !== null ? (
				<DatabaseErrorPanel
					error={rows.error}
					onRetry={() => {
						void rows.refetch();
					}}
				>
					{query.filters.length === 0 ? null : (
						<div className="db-error__actions">
							<Button
								variant="outline"
								size="sm"
								onClick={() => setSearch({ filter: [], offset: 0 })}
							>
								Clear filters
							</Button>
						</div>
					)}
				</DatabaseErrorPanel>
			) : rows.isPending ? (
				<div className="db-table__skeleton" aria-busy="true">
					{Array.from({ length: SKELETON_ROWS }, (_, row) => (
						<Skeleton key={row} className="db-table__skeleton-row" />
					))}
				</div>
			) : (
				<DataGrid
					columns={gridColumns}
					rows={pageRows}
					rowOffset={page?.offset ?? query.offset}
					sort={sort}
					onSortChange={(next) =>
						setSearch({
							sort:
								next === null ? undefined : `${next.column}:${next.direction}`,
							offset: 0,
						})
					}
					onRowActivate={setActiveRow}
					isFetching={rows.isFetching}
					emptyMessage={
						query.filters.length === 0
							? "This table has no rows."
							: "No rows match these filters."
					}
				/>
			)}

			<footer className="db-table__footer">
				<Select
					value={String(query.limit)}
					onValueChange={(next: unknown) => {
						const size = Number(next);
						if (Number.isFinite(size)) setSearch({ limit: size, offset: 0 });
					}}
				>
					<SelectTrigger className="db-table__page-size">
						<SelectValue>
							{(selected: unknown) => `${String(selected)} rows`}
						</SelectValue>
					</SelectTrigger>
					<SelectContent>
						{PAGE_SIZES.map((size) => (
							<SelectItem key={size} value={String(size)}>
								{size} rows
							</SelectItem>
						))}
					</SelectContent>
				</Select>

				{page?.limitClamped === true ? (
					<span className="db-table__note">page size clamped by the lane</span>
				) : null}

				<span className="db-table__range">
					{pageRows.length === 0
						? "No rows"
						: `Showing ${EXACT_COUNT.format(query.offset + 1)}–${EXACT_COUNT.format(query.offset + pageRows.length)}`}
					{exact === undefined ? "" : ` of ${EXACT_COUNT.format(exact)}`}
				</span>

				{exact === undefined ? (
					<Button
						variant="ghost"
						size="xs"
						disabled={count.isFetching}
						onClick={() => setCountFor(countKey)}
					>
						<Sigma size={13} aria-hidden="true" />
						{count.isFetching ? "Counting…" : "Count rows"}
					</Button>
				) : null}

				<div className="db-table__spacer" />

				<Button
					variant="outline"
					size="sm"
					disabled={query.offset === 0}
					onClick={() =>
						setSearch({ offset: Math.max(0, query.offset - query.limit) })
					}
				>
					<ChevronLeft size={14} aria-hidden="true" />
					Previous
				</Button>
				<Button
					variant="outline"
					size="sm"
					disabled={
						exact === undefined
							? pageRows.length < query.limit
							: query.offset + query.limit >= exact
					}
					onClick={() => setSearch({ offset: query.offset + query.limit })}
				>
					Next
					<ChevronRight size={14} aria-hidden="true" />
				</Button>
			</footer>

			<RowSheet
				open={activeRow !== null}
				onOpenChange={(next) => {
					if (!next) setActiveRow(null);
				}}
				table={table}
				rowIndex={(page?.offset ?? query.offset) + (activeRow ?? 0)}
				fields={fields}
			/>
		</div>
	);
};
