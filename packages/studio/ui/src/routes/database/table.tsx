import { Button } from "@senly/ui/react/button";
import { Skeleton } from "@senly/ui/react/skeleton";
import { getRouteApi } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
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
import { useRefresh } from "../../lib/use-refresh";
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

const SKELETON_ROWS = 12;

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
	const resolvedSchema = useMemo(() => {
		const tables = snapshot.data?.tables;
		if (tables === undefined) return null;
		const inSchema = tables.some(
			(candidate) =>
				candidate.name === table && candidate.schema === search.schema,
		);
		if (inSchema) return search.schema;
		return (
			tables.find((candidate) => candidate.name === table)?.schema ??
			search.schema
		);
	}, [snapshot.data, table, search.schema]);
	const rows = useTableRows(
		client,
		query,
		resolvedSchema !== null && resolvedSchema === search.schema,
	);

	const countKey = `${query.schema}.${query.table}|${query.filters.map(encodeFilter).join("&")}`;
	const [countFor, setCountFor] = useState<string | null>(null);
	const count = useTableRowCount(client, query, countFor === countKey);

	const [activeRow, setActiveRow] = useState<number | null>(null);
	const [hidden, setHidden] = useState<Record<string, true>>({});

	const meta =
		snapshot.data?.tables.find(
			(candidate) =>
				candidate.name === table && candidate.schema === search.schema,
		) ?? null;
	const { refresh, refreshing } = useRefresh(async () => {
		if (search.view === "structure") await snapshot.refetch();
		else await rows.refetch();
	});

	const setSearch = (patch: Partial<TableSearch>): void => {
		void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
	};

	useEffect(() => {
		if (resolvedSchema !== null && resolvedSchema !== search.schema) {
			void navigate({
				search: (prev) => ({ ...prev, schema: resolvedSchema }),
				replace: true,
			});
		}
	}, [resolvedSchema, search.schema, navigate]);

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
	const [firstFilter] = query.filters;
	const emptyMessage =
		firstFilter === undefined
			? "This table has no rows."
			: query.filters.length === 1
				? `No rows match ${describeFilter(firstFilter)}.`
				: `No rows match all ${query.filters.length} filters.`;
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
				onViewChange={(view) => setSearch({ view })}
				columns={columnNames}
				filterColumns={meta?.columns ?? null}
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
				rangeEnd={page === undefined ? null : query.offset + pageRows.length}
				total={exact ?? null}
				counting={count.isFetching}
				countError={
					countFor === countKey && !count.isFetching ? count.error : null
				}
				onCount={() => {
					if (countFor === countKey) void count.refetch();
					else setCountFor(countKey);
				}}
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
				refreshing={refreshing}
				onRefresh={refresh}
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
							actions={
								query.filters.length === 0 ? undefined : (
									<Button
										variant="outline"
										size="sm"
										onClick={() => setSearch({ filter: [], offset: 0 })}
									>
										Clear filters
									</Button>
								)
							}
						/>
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
				title={table}
				rowIndex={(page?.offset ?? query.offset) + (activeRow ?? 0)}
				fields={fields}
			/>
		</div>
	);
};
