import { Button } from "@senly/ui/button";
import { Skeleton } from "@senly/ui/skeleton";
import { getRouteApi } from "@tanstack/react-router";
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
import { describeFilter, FilterChips } from "./filter-bar";
import { RowSheet } from "./row-sheet";
import type { RowField } from "./row-sheet";
import { encodeFilter, rowsQueryFromSearch } from "./search";
import type { TableSearch } from "./search";
import { StructureView } from "./structure";
import { ExplorerToolbar } from "./toolbar";

const route = getRouteApi("/database/$table");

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
	// Visibility is a glance, not a view: it stays out of the URL so a shared
	// link never hides a column from the person opening it.
	const [hidden, setHidden] = useState<Record<string, true>>({});

	const meta =
		snapshot.data?.tables.find(
			(candidate) =>
				candidate.name === table && candidate.schema === search.schema,
		) ?? null;

	/**
	 * Everything except `view` still writes through the router, and stays that
	 * way. Sorting, resizing the page and changing a filter each reset `offset`
	 * in the same action, so `offset` has exactly one owner only while those
	 * updates are one write; splitting them across nuqs keys would race, and
	 * would cost a history entry and a refetch each. `filter` cannot move at
	 * all: the contract's `encodeRowsQuery` appends repeated `filter` params
	 * and `decodeRowsQuery` reads them with `getAll`, which is what makes a URL
	 * from the address bar the same string the connector's rows route parses.
	 */
	const setSearch = (patch: Partial<TableSearch>): void => {
		// `replace` keeps the URL shareable without turning every sort click
		// into a history entry the back button has to walk out of.
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	// `keepPreviousData` is what stops within-table paging from flashing, but
	// across tables it would hand us the previous table's rows while the new
	// query resolves — one table's data under another's header. The page says
	// which table it belongs to, so anything else counts as absent.
	const fresh =
		rows.data !== undefined &&
		rows.data.table === table &&
		rows.data.schema === search.schema;
	const page = fresh ? rows.data : undefined;
	const columnNames =
		page?.columns ?? meta?.columns.map((column) => column.name) ?? [];
	const columnsByName: Record<string, TableMeta["columns"][number]> = {};
	for (const column of meta?.columns ?? []) columnsByName[column.name] = column;
	const foreignKeys = foreignKeysByColumn(meta);

	// One pass over the columns yields both halves of the projection: the
	// grid's own column list, and the cell positions a hidden column removes
	// from every row (the grid reads rows positionally).
	const gridColumns: DataGridColumn[] = [];
	const keptIndexes: number[] = [];
	for (let index = 0; index < columnNames.length; index++) {
		const name = columnNames[index];
		if (name === undefined || hidden[name] === true) continue;
		const column = columnsByName[name];
		keptIndexes.push(index);
		gridColumns.push({
			id: name,
			header: name,
			dataType: column?.dataType ?? "unknown",
			isPrimaryKey: column?.isPrimaryKey ?? false,
			nullable: column?.nullable ?? true,
			foreignKey: foreignKeys[name] ?? null,
		});
	}

	const sort: DataGridSort | null =
		query.sort === undefined
			? null
			: { column: query.sort.column, direction: query.sort.direction };

	const pageRows = page?.rows ?? [];
	const gridRows =
		keptIndexes.length === columnNames.length
			? pageRows
			: pageRows.map((row) => keptIndexes.map((index) => row[index] ?? null));

	const exact = count.data?.count;
	// A filtered page that came back empty names what matched nothing; the
	// chips above it carry the "Clear filters" action.
	const [firstFilter] = query.filters;
	const emptyMessage =
		firstFilter === undefined
			? "This table has no rows."
			: query.filters.length === 1
				? `No rows match ${describeFilter(firstFilter)}.`
				: `No rows match all ${query.filters.length} filters.`;
	// The row sheet shows the whole row, including columns folded out of the
	// grid: the reader asked for this record, not for the current projection.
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

	const structure = search.view === "structure";

	return (
		<div className="db-table">
			<ExplorerToolbar
				view={search.view}
				columns={columnNames}
				filterColumns={meta?.columns ?? []}
				filters={query.filters}
				onFiltersChange={(next: RowFilter[]) =>
					setSearch({ filter: next.map(encodeFilter), offset: 0 })
				}
				sort={sort}
				onSortChange={(next) =>
					setSearch({
						sort:
							next === null ? undefined : `${next.column}:${next.direction}`,
						offset: 0,
					})
				}
				hidden={hidden}
				onHiddenChange={setHidden}
				tookMs={page?.tookMs ?? null}
				limit={query.limit}
				onLimitChange={(next) => setSearch({ limit: next, offset: 0 })}
				rangeStart={pageRows.length === 0 ? 0 : query.offset + 1}
				rangeEnd={query.offset + pageRows.length}
				total={exact ?? null}
				counting={count.isFetching}
				onCount={() => setCountFor(countKey)}
				canPrevious={query.offset > 0}
				canNext={
					exact === undefined
						? pageRows.length >= query.limit
						: query.offset + query.limit < exact
				}
				onPrevious={() =>
					setSearch({ offset: Math.max(0, query.offset - query.limit) })
				}
				onNext={() => setSearch({ offset: query.offset + query.limit })}
				isFetching={structure ? snapshot.isFetching : rows.isFetching}
				onRefresh={() => {
					if (structure) void snapshot.refetch();
					else void rows.refetch();
				}}
			/>

			{structure ? (
				meta === null ? (
					<div className="db-table__skeleton" aria-busy="true">
						{Array.from({ length: SKELETON_ROWS }, (_, row) => (
							<Skeleton key={row} className="db-table__skeleton-row" />
						))}
					</div>
				) : (
					<StructureView meta={meta} />
				)
			) : (
				<>
					{query.filters.length === 0 ? null : (
						<FilterChips
							filters={query.filters}
							onChange={(next: RowFilter[]) =>
								setSearch({ filter: next.map(encodeFilter), offset: 0 })
							}
						/>
					)}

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
					) : rows.isPending || !fresh ? (
						<div className="db-table__skeleton" aria-busy="true">
							{Array.from({ length: SKELETON_ROWS }, (_, row) => (
								<Skeleton key={row} className="db-table__skeleton-row" />
							))}
						</div>
					) : (
						<DataGrid
							columns={gridColumns}
							rows={gridRows}
							rowOffset={page?.offset ?? query.offset}
							sort={sort}
							onSortChange={(next) =>
								setSearch({
									sort:
										next === null
											? undefined
											: `${next.column}:${next.direction}`,
									offset: 0,
								})
							}
							onRowActivate={setActiveRow}
							isFetching={rows.isFetching}
							emptyMessage={emptyMessage}
						/>
					)}
				</>
			)}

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
