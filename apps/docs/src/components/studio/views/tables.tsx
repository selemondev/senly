"use client";

import { useId, useRef, useState } from "react";

import { cn } from "@/components/landing/kit/cn";

import { TABLES } from "../fixture";
import type { Cell, DbTable, ViewProps } from "../types";
import { Badge, Button, Icon, Muted, ViewHeader } from "../ui";

const ROW_COUNT = new Intl.NumberFormat("en-US", {
	notation: "compact",
	maximumFractionDigits: 2,
});

const EXACT_COUNT = new Intl.NumberFormat("en-US");

type CellKind = "boolean" | "number" | "text";

/** Types Postgres ships, in both spellings; any other column type in the Senly schema is one of its enums. */
const BUILTIN_TYPES = {
	bigint: "number",
	bool: "boolean",
	boolean: "boolean",
	bytea: "text",
	character: "text",
	"character varying": "text",
	date: "text",
	"double precision": "number",
	float4: "number",
	float8: "number",
	int2: "number",
	int4: "number",
	int8: "number",
	integer: "number",
	json: "text",
	jsonb: "text",
	numeric: "number",
	real: "number",
	smallint: "number",
	text: "text",
	timestamp: "text",
	"timestamp with time zone": "text",
	"timestamp without time zone": "text",
	timestamptz: "text",
	uuid: "text",
	varchar: "text",
} as const satisfies Record<string, CellKind>;

const builtinKind = (type: string): CellKind | undefined =>
	Object.entries(BUILTIN_TYPES).find(([name]) => name === type)?.[1];

const TABS = ["Data", "Structure"] as const;

const FOCUS =
	"focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

function CellValue({ value, kind }: { value: Cell; kind: CellKind }) {
	if (value === null)
		return (
			<span className="text-fd-muted-foreground" title="NULL (no value)">
				NULL
			</span>
		);
	const text = String(value);
	if (kind === "boolean") return <span className="font-mono">{text}</span>;
	if (kind === "number")
		return <span className="font-mono tabular-nums">{text}</span>;
	return (
		<span className="block max-w-56 truncate font-mono" title={text}>
			{text}
		</span>
	);
}

function DataGrid({
	table,
	rows,
	emptyMessage,
}: {
	table: DbTable;
	rows: DbTable["rows"];
	emptyMessage: string;
}) {
	if (rows.length === 0) {
		return (
			<p className="px-3 py-10 text-center text-[11px] text-fd-muted-foreground">
				{emptyMessage}
			</p>
		);
	}
	return (
		<table className="min-w-full border-separate border-spacing-0 text-[10.5px]">
			<caption className="sr-only">Rows of {table.name}</caption>
			<thead>
				<tr>
					<th
						scope="col"
						title="Row number"
						className="sticky top-0 left-0 z-20 w-8 border-r border-b border-fd-border bg-fd-muted px-2 py-1 text-right font-normal text-fd-muted-foreground"
					>
						#
					</th>
					{table.columns.map((column) => (
						<th
							key={column.name}
							scope="col"
							title={`${column.name} · ${column.type}`}
							className="sticky top-0 z-10 border-r border-b border-fd-border bg-fd-muted px-2 py-1 text-left font-normal whitespace-nowrap"
						>
							<span className="flex items-baseline gap-1.5">
								<span className="font-medium text-fd-foreground" translate="no">
									{column.name}
								</span>
								<span className="font-mono text-[9.5px] text-fd-muted-foreground">
									{column.type}
								</span>
							</span>
						</th>
					))}
				</tr>
			</thead>
			<tbody>
				{rows.map((row, rowIndex) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: rows are positional, as in the real grid
					<tr key={rowIndex}>
						<td className="sticky left-0 border-r border-b border-fd-border bg-fd-card px-2 py-1 text-right font-mono text-fd-muted-foreground tabular-nums">
							{rowIndex + 1}
						</td>
						{table.columns.map((column, columnIndex) => {
							const kind = builtinKind(column.type) ?? "text";
							return (
								<td
									key={column.name}
									className={cn(
										"border-r border-b border-fd-border px-2 py-1 whitespace-nowrap",
										kind === "number" && "text-right",
									)}
								>
									<CellValue value={row[columnIndex] ?? null} kind={kind} />
								</td>
							);
						})}
					</tr>
				))}
			</tbody>
		</table>
	);
}

function Structure({ table }: { table: DbTable }) {
	return (
		<section className="flex flex-col gap-2 px-3 pt-1 pb-3">
			<header className="flex items-center gap-2">
				<h4 className="text-[11.5px] font-semibold">Columns</h4>
				<Muted>{table.columns.length}</Muted>
			</header>
			<div className="overflow-x-auto rounded-lg border border-fd-border">
				<table className="w-full text-[10.5px]">
					<caption className="sr-only">Columns of {table.name}</caption>
					<thead className="bg-fd-muted/50 text-fd-muted-foreground">
						<tr>
							<th scope="col" className="px-2.5 py-1.5 text-left font-normal">
								Name
							</th>
							<th scope="col" className="px-2.5 py-1.5 text-left font-normal">
								Type
							</th>
							<th scope="col" className="px-2.5 py-1.5 text-left font-normal">
								Attributes
							</th>
						</tr>
					</thead>
					<tbody>
						{table.columns.map((column) => (
							<tr key={column.name} className="border-t border-fd-border">
								<td className="px-2.5 py-1.5 font-mono" translate="no">
									{column.name}
								</td>
								<td className="px-2.5 py-1.5 font-mono text-fd-muted-foreground">
									{column.type}
								</td>
								<td className="px-2.5 py-1.5">
									<span className="flex gap-1">
										{column.name === "id" ? (
											<Badge tone="neutral">pk</Badge>
										) : null}
										{builtinKind(column.type) !== undefined ||
										column.type.endsWith("[]") ? null : (
											<Badge tone="neutral">enum</Badge>
										)}
									</span>
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</section>
	);
}

interface TableFilter {
	column: string;
	value: string;
}

export function TablesView({
	initialTable,
	initialFilter,
}: ViewProps & { initialTable?: string; initialFilter?: TableFilter }) {
	const [selected, setSelected] = useState(
		() =>
			(TABLES.find((table) => table.name === initialTable) ?? TABLES[0])
				?.name ?? "",
	);
	const [tab, setTab] = useState(0);
	const tabsId = useId();
	const [filter, setFilter] = useState<TableFilter | null>(
		initialFilter ?? null,
	);
	const [needle, setNeedle] = useState("");
	const [listOpen, setListOpen] = useState(false);
	const toggleRef = useRef<HTMLButtonElement>(null);
	const gridRef = useRef<HTMLDivElement>(null);

	const table = TABLES.find((candidate) => candidate.name === selected);
	const term = needle.trim().toLowerCase();
	const listed = [...TABLES]
		.filter((candidate) => candidate.name.toLowerCase().includes(term))
		.sort((a, b) => a.name.localeCompare(b.name));

	const filterIndex =
		filter === null || table === undefined
			? -1
			: table.columns.findIndex((column) => column.name === filter.column);
	const rows =
		table === undefined
			? []
			: filter === null
				? table.rows
				: table.rows.filter((row) => {
						const cell = row[filterIndex];
						return (
							cell !== undefined &&
							cell !== null &&
							String(cell) === filter.value
						);
					});

	const pick = (name: string) => {
		setSelected(name);
		setTab(0);
		setFilter(null);
		if (listOpen) {
			setListOpen(false);
			toggleRef.current?.focus();
		}
	};

	const clearFilter = () => {
		setFilter(null);
		gridRef.current?.focus();
	};

	return (
		<div className="relative flex size-full min-h-0">
			<aside
				aria-label="Database tables"
				className={cn(
					"w-44 shrink-0 flex-col border-r border-fd-border bg-fd-card @min-[36rem]:static @min-[36rem]:flex @min-[36rem]:shadow-none",
					listOpen ? "absolute inset-y-0 left-0 z-30 flex shadow-lg" : "hidden",
				)}
			>
				<div className="p-2">
					<input
						type="search"
						value={needle}
						onChange={(event) => setNeedle(event.target.value)}
						placeholder="Search tables"
						aria-label="Search tables"
						spellCheck={false}
						autoComplete="off"
						className={cn(
							"h-6 w-full rounded-md border border-fd-border bg-fd-card px-2 text-[10.5px] text-fd-foreground placeholder:text-fd-muted-foreground",
							FOCUS,
						)}
					/>
				</div>
				<div className="min-h-0 flex-1 overflow-auto px-1.5 pb-2">
					{listed.length === 0 ? (
						<p className="px-1.5 py-2 text-[10.5px] text-fd-muted-foreground">
							No table matches “{needle}”.
						</p>
					) : (
						<section>
							<h4 className="px-1.5 pt-1 pb-1 text-[10px] font-medium text-fd-muted-foreground">
								Senly
							</h4>
							<ul className="flex flex-col gap-px">
								{listed.map((candidate) => {
									const active = candidate.name === selected;
									return (
										<li key={candidate.name}>
											<button
												type="button"
												aria-current={active ? "true" : undefined}
												onClick={() => pick(candidate.name)}
												title={candidate.name}
												className={cn(
													"flex h-6 w-full items-center gap-1.5 rounded-md px-1.5 text-left text-[11px]",
													active
														? "bg-fd-muted font-medium text-fd-foreground"
														: "text-fd-muted-foreground hover:bg-fd-muted/60 hover:text-fd-foreground",
													FOCUS,
												)}
											>
												<Icon name="grid" />
												<span
													className="min-w-0 flex-1 truncate font-mono"
													translate="no"
												>
													{candidate.name}
												</span>
												<span
													className="shrink-0 text-[10px] text-fd-muted-foreground tabular-nums"
													title={`${EXACT_COUNT.format(candidate.rowCount)} rows`}
												>
													{ROW_COUNT.format(candidate.rowCount)}
												</span>
											</button>
										</li>
									);
								})}
							</ul>
						</section>
					)}
				</div>
			</aside>

			<section
				aria-label={`${table?.name ?? "Database"} table`}
				className="flex min-w-0 flex-1 flex-col"
			>
				<ViewHeader
					title={table?.name ?? "Tables"}
					tabs={TABS}
					tabsId={tabsId}
					activeTab={tab}
					onTab={setTab}
				>
					{table === undefined || tab !== 0 ? null : (
						<span className="hidden text-[10.5px] tabular-nums @min-[30rem]:inline">
							<Muted>
								{rows.length === 0
									? "0 rows"
									: filter === null
										? `1–${rows.length} of ${EXACT_COUNT.format(table.rowCount)}`
										: `1–${rows.length}`}
							</Muted>
						</span>
					)}
					<Button
						ref={toggleRef}
						size="icon"
						variant="ghost"
						label={listOpen ? "Hide table list" : "Show table list"}
						onClick={() => setListOpen((open) => !open)}
						className="@min-[36rem]:hidden"
					>
						<Icon name="menu" />
					</Button>
				</ViewHeader>

				<div
					role="tabpanel"
					id={`${tabsId}-panel`}
					aria-labelledby={`${tabsId}-tab-${tab}`}
					className="flex min-h-0 flex-1 flex-col"
				>
					{filter === null || tab !== 0 ? null : (
						<div className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-fd-border px-3 py-1.5">
							<span className="inline-flex h-6 max-w-full min-w-0 items-center gap-1 rounded-md border border-fd-border bg-fd-muted/50 pl-2 font-mono text-[10.5px]">
								<span className="shrink-0" translate="no">
									{filter.column}
								</span>
								<span className="shrink-0 text-fd-muted-foreground">=</span>
								<span
									className="min-w-0 truncate"
									title={filter.value}
									translate="no"
								>
									{filter.value}
								</span>
								<Button
									size="icon"
									variant="ghost"
									label={`Remove filter on ${filter.column}`}
									onClick={clearFilter}
								>
									<Icon name="close" />
								</Button>
							</span>
							<Button size="sm" variant="ghost" onClick={clearFilter}>
								Clear filters
							</Button>
						</div>
					)}

					<div
						key={`${selected}:${tab}`}
						ref={gridRef}
						tabIndex={-1}
						className="min-h-0 flex-1 overflow-auto border-t border-fd-border outline-none"
					>
						{table === undefined ? (
							<p className="px-3 py-10 text-center text-[11px] text-fd-muted-foreground">
								Pick a table to see its rows.
							</p>
						) : tab === 0 ? (
							<DataGrid
								table={table}
								rows={rows}
								emptyMessage={
									filter === null
										? "This table has no rows."
										: `No rows match ${filter.column} = ${filter.value}.`
								}
							/>
						) : (
							<Structure table={table} />
						)}
					</div>
				</div>
			</section>
		</div>
	);
}
