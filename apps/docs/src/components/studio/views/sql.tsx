"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";

import { cn } from "@/components/landing/kit/cn";

import { SAVED_QUERIES } from "../fixture";
import type { Cell, SavedQuery, ViewProps } from "../types";
import { Button, Icon, Kbd, useLatency } from "../ui";
import { ExplainTree } from "./explain-tree";

const RUN_LATENCY_MS = 450;
const COUNT = new Intl.NumberFormat("en-US");

const EDITOR_LINES = SAVED_QUERIES.reduce(
	(most, query) => Math.max(most, query.sql.split("\n").length),
	1,
);

const NUMERIC_TYPES = [
	"int2",
	"int4",
	"int8",
	"numeric",
	"float4",
	"float8",
] as const;

const FOCUS_RING =
	"focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

const KEYWORD =
	/^(?:select|from|where|join|left|right|inner|outer|on|group|by|order|limit|offset|and|or|not|as|is|null|in|desc|asc|having|distinct|with|case|when|then|else|end|count|sum|avg|min|max|coalesce|date_trunc|now|interval|between|like|true|false|union|all|filter)$/i;

const SQL_TOKEN =
	/(--[^\n]*)|('(?:[^']|'')*')|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_][A-Za-z0-9_]*)\b/g;

function highlightSql(sql: string): ReactNode[] {
	const out: ReactNode[] = [];
	let last = 0;
	for (const match of sql.matchAll(SQL_TOKEN)) {
		const [text, comment, quoted, numeric, word] = match;
		const at = match.index ?? 0;
		const className = comment
			? "text-fd-muted-foreground"
			: quoted
				? "text-[var(--senly-color-success-subtle-foreground)]"
				: numeric
					? "text-[var(--senly-color-brand-emphasis)]"
					: word && KEYWORD.test(word)
						? "font-medium text-[var(--senly-color-primary)]"
						: null;
		if (className === null) continue;
		if (at > last) out.push(sql.slice(last, at));
		out.push(
			<span key={at} className={className}>
				{text}
			</span>,
		);
		last = at + text.length;
	}
	if (last < sql.length) out.push(sql.slice(last));
	return out;
}

type ExportFormat = "csv" | "tsv" | "json";

const FORMATS: readonly {
	format: ExportFormat;
	label: string;
	mime: string;
	note: string;
}[] = [
	{
		format: "csv",
		label: "CSV",
		mime: "text/csv;charset=utf-8",
		note: "RFC 4180. NULL is an empty field; an empty string is quoted.",
	},
	{
		format: "tsv",
		label: "TSV",
		mime: "text/tab-separated-values;charset=utf-8",
		note: "Postgres text format. NULL is \\N; tabs and newlines are escaped.",
	},
	{
		format: "json",
		label: "JSON",
		mime: "application/json;charset=utf-8",
		note: "The lossless one: null stays null and an empty string stays empty.",
	},
];

const CSV_QUOTED = /[",\r\n]/;

function csvField(value: Cell): string {
	if (value === null) return "";
	const text = String(value);
	// Quoted so an empty string isn't read back as NULL.
	if (text === "" || CSV_QUOTED.test(text))
		return `"${text.replace(/"/g, '""')}"`;
	return text;
}

function tsvField(value: Cell): string {
	if (value === null) return "\\N";
	// Backslash first, or the escapes introduced below would be escaped again.
	return String(value)
		.replace(/\\/g, "\\\\")
		.replace(/\t/g, "\\t")
		.replace(/\n/g, "\\n")
		.replace(/\r/g, "\\r");
}

/** Numbers repeated names from `#2`, as Studio does, so a join's duplicate columns keep distinct keys. */
function uniqueColumnNames(columns: readonly string[]): string[] {
	const taken = new Set<string>();
	return columns.map((column) => {
		let candidate = column;
		for (let attempt = 2; taken.has(candidate); attempt += 1) {
			candidate = `${column}#${attempt}`;
		}
		taken.add(candidate);
		return candidate;
	});
}

function serializeExport(query: SavedQuery, format: ExportFormat): string {
	const header = uniqueColumnNames(query.columns.map((column) => column.name));
	if (format === "json") {
		const records = query.rows.map((row) => {
			// Null-prototype so a column named `__proto__` isn't silently dropped.
			const record: Record<string, Cell> = Object.create(null);
			header.forEach((name, index) => {
				record[name] = row[index] ?? null;
			});
			return record;
		});
		return `${JSON.stringify(records, null, 2)}\n`;
	}
	const field = format === "csv" ? csvField : tsvField;
	const separator = format === "csv" ? "," : "\t";
	const newline = format === "csv" ? "\r\n" : "\n";
	const lines = [
		header.map(field).join(separator),
		...query.rows.map((row) =>
			header.map((_name, index) => field(row[index] ?? null)).join(separator),
		),
	];
	return `${lines.join(newline)}${newline}`;
}

function download(text: string, filename: string, mime: string) {
	const url = URL.createObjectURL(new Blob([text], { type: mime }));
	const link = document.createElement("a");
	link.href = url;
	link.download = filename;
	document.body.append(link);
	link.click();
	link.remove();
	URL.revokeObjectURL(url);
}

function rowCountLabel(count: number): string {
	if (count === 0) return "No rows";
	if (count === 1) return "1 row";
	return `${COUNT.format(count)} rows`;
}

function ExportMenu({ query }: { query: SavedQuery | null }) {
	const [open, setOpen] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const menuRef = useRef<HTMLDivElement>(null);
	const menuId = useId();

	useEffect(() => {
		if (!open) return;
		menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target;
			if (!(target instanceof Node)) return;
			if (
				menuRef.current?.contains(target) ||
				triggerRef.current?.contains(target)
			) {
				return;
			}
			setOpen(false);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [open]);

	const close = () => {
		setOpen(false);
		triggerRef.current?.focus();
	};

	const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		const items = Array.from(
			menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [],
		);
		const at = items.findIndex((item) => item === document.activeElement);
		const focus = (index: number) =>
			items[(index + items.length) % items.length]?.focus();
		switch (event.key) {
			case "ArrowDown":
				focus(at + 1);
				break;
			case "ArrowUp":
				focus(at - 1);
				break;
			case "Home":
				focus(0);
				break;
			case "End":
				focus(items.length - 1);
				break;
			case "Escape":
				event.stopPropagation();
				close();
				break;
			case "Tab":
				setOpen(false);
				return;
			default:
				return;
		}
		event.preventDefault();
	};

	const scope =
		query === null ? "" : `Export ${COUNT.format(query.rows.length)} rows`;

	return (
		<div className="relative">
			<button
				ref={triggerRef}
				type="button"
				disabled={query === null}
				aria-haspopup="menu"
				aria-expanded={open}
				aria-controls={open ? menuId : undefined}
				onClick={() => setOpen((current) => !current)}
				onKeyDown={(event) => {
					if (event.key !== "ArrowDown" || query === null) return;
					event.preventDefault();
					setOpen(true);
				}}
				className={cn(
					"inline-flex h-6 items-center gap-1 rounded-md border border-fd-border bg-fd-card px-2 text-[10.5px] whitespace-nowrap text-fd-foreground hover:bg-fd-muted disabled:pointer-events-none disabled:text-fd-muted-foreground",
					FOCUS_RING,
				)}
			>
				<Icon name="download" />
				Export
			</button>
			{open && query !== null ? (
				<div
					ref={menuRef}
					id={menuId}
					role="menu"
					aria-label={scope}
					onKeyDown={onMenuKeyDown}
					className="absolute top-full right-0 z-20 mt-1 min-w-36 rounded-md border border-fd-border bg-fd-card p-1 shadow-md"
				>
					<div
						aria-hidden="true"
						className="px-2 py-1 text-[10px] text-fd-muted-foreground"
					>
						{scope}
					</div>
					{FORMATS.map((item) => (
						<button
							key={item.format}
							type="button"
							role="menuitem"
							tabIndex={-1}
							title={item.note}
							onClick={() => {
								download(
									serializeExport(query, item.format),
									`senly-query-${new Date().toISOString().slice(0, 19).replace(/[:.]/g, "-")}.${item.format}`,
									item.mime,
								);
								close();
							}}
							className="flex h-7 w-full items-center gap-2 rounded px-2 text-left text-[11px] text-fd-foreground outline-none hover:bg-fd-muted focus-visible:bg-fd-muted"
						>
							<Icon name="download" className="text-fd-muted-foreground" />
							{item.label}
						</button>
					))}
				</div>
			) : null}
		</div>
	);
}

function CellText({ value }: { value: Cell }) {
	if (value === null)
		return <span className="text-fd-muted-foreground italic">NULL</span>;
	return <>{String(value)}</>;
}

function ResultsGrid({ query }: { query: SavedQuery }) {
	return (
		<div className="min-h-0 flex-1 overflow-auto">
			<table className="w-max min-w-full border-separate border-spacing-0 text-[10.5px]">
				<caption className="sr-only">{query.label} results</caption>
				<thead>
					<tr>
						{query.columns.map((column, index) => (
							<th
								key={`${column.name}-${index}`}
								scope="col"
								className="sticky top-0 h-7 border-b border-fd-border bg-fd-card px-2.5 text-left font-normal whitespace-nowrap text-fd-foreground"
							>
								{column.name}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{query.rows.map((row, rowIndex) => (
						<tr key={rowIndex} className="hover:bg-fd-muted/50">
							{query.columns.map((column, index) => {
								const value = row[index] ?? null;
								const numeric = NUMERIC_TYPES.some(
									(type) => type === column.type,
								);
								return (
									<td
										key={`${column.name}-${index}`}
										className={cn(
											"h-7 border-b border-fd-border px-2.5 font-mono whitespace-nowrap",
											numeric && "text-right tabular-nums",
										)}
									>
										<CellText value={value} />
									</td>
								);
							})}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

function Running() {
	return (
		<div aria-busy="true" className="flex flex-1 flex-col gap-2 p-3">
			<span className="text-[10.5px] text-fd-muted-foreground">Running…</span>
			{[0, 1, 2, 3].map((row) => (
				<span
					key={row}
					className="h-4 rounded bg-fd-muted motion-safe:animate-pulse"
				/>
			))}
		</div>
	);
}

function Idle({ children }: { children: ReactNode }) {
	return (
		<p className="flex flex-1 items-center justify-center p-4 text-center text-[11px] text-fd-muted-foreground">
			{children}
		</p>
	);
}

export function SqlView({
	initialQueryId,
}: ViewProps & { initialQueryId?: string }) {
	const [selectedId, setSelectedId] = useState(
		() =>
			(
				SAVED_QUERIES.find((query) => query.id === initialQueryId) ??
				SAVED_QUERIES[0]
			)?.id,
	);
	const [ranId, setRanId] = useState<string | null>(null);
	const [running, setRunning] = useState(false);
	const later = useLatency();
	// A ref as well as state: two Ctrl+Enter presses in one tick both see `running` as false.
	const runningRef = useRef(false);

	const selected =
		SAVED_QUERIES.find((query) => query.id === selectedId) ?? null;
	const ran = SAVED_QUERIES.find((query) => query.id === ranId) ?? null;

	const run = () => {
		if (runningRef.current || selected === null) return;
		runningRef.current = true;
		setRunning(true);
		const id = selected.id;
		later(RUN_LATENCY_MS, () => {
			runningRef.current = false;
			setRanId(id);
			setRunning(false);
		});
	};

	const lines = selected?.sql.split("\n") ?? [];
	const gutterWidth = `calc(${String(lines.length).length}ch + 1rem)`;

	return (
		<div
			className="flex size-full min-h-0 flex-col @container"
			onKeyDown={(event) => {
				if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
				event.preventDefault();
				run();
			}}
		>
			<div className="flex flex-none flex-wrap items-center gap-x-3 gap-y-2 border-b border-fd-border px-3 py-2">
				<Button variant="primary" size="sm" label="Run query" onClick={run}>
					<Icon name="play" />
					Run query
					<span className="hidden @min-[26rem]:inline-flex">
						<Kbd>Ctrl ↵</Kbd>
					</span>
				</Button>
				<div
					role="group"
					aria-label="Saved queries"
					className="-my-1 flex min-w-0 flex-1 basis-48 flex-wrap items-center gap-1 p-1"
				>
					<span className="flex-none pr-1 text-[10.5px] text-fd-muted-foreground">
						Saved
					</span>
					{SAVED_QUERIES.map((query) => (
						<button
							key={query.id}
							type="button"
							aria-pressed={query.id === selectedId}
							onClick={() => setSelectedId(query.id)}
							className={cn(
								"inline-flex h-6 flex-none items-center rounded-md border px-2 text-[10.5px] whitespace-nowrap",
								query.id === selectedId
									? "border-fd-border bg-fd-card text-fd-foreground"
									: "border-transparent text-fd-muted-foreground hover:bg-fd-muted hover:text-fd-foreground",
								FOCUS_RING,
							)}
						>
							{query.label}
						</button>
					))}
				</div>
			</div>

			<section
				aria-label="SQL editor"
				style={{ minHeight: `calc(${EDITOR_LINES} * 1.25rem + 1rem + 1px)` }}
				className="relative flex-none border-b border-fd-border bg-fd-muted/30 font-mono text-[11px] leading-5"
			>
				<div
					aria-hidden="true"
					style={{ width: gutterWidth }}
					className="absolute inset-y-0 left-0 bg-fd-muted"
				/>
				<pre
					tabIndex={0}
					className="relative py-2 text-fd-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand"
				>
					<code className="block">
						{lines.map((line, index) => (
							<span key={index} className="flex">
								<span
									aria-hidden="true"
									style={{ width: gutterWidth }}
									className="flex-none px-2 text-right text-fd-muted-foreground tabular-nums select-none"
								>
									{index + 1}
								</span>
								<span className="min-w-0 flex-1 px-3 whitespace-pre-wrap [overflow-wrap:anywhere]">
									{highlightSql(line)}
								</span>
							</span>
						))}
					</code>
				</pre>
			</section>

			<div className="flex min-h-0 flex-1 flex-col">
				<div className="flex h-9 flex-none items-center gap-2 border-b border-fd-border px-3 font-mono text-[10.5px] text-fd-muted-foreground tabular-nums">
					<p role="status" className="min-w-0 truncate">
						{running ? (
							"Running…"
						) : ran === null ? null : ran.plan === null ? (
							rowCountLabel(ran.rows.length)
						) : (
							<>
								<span aria-hidden="true">{rowCountLabel(1)}</span>
								<span className="sr-only">Query plan ready.</span>
							</>
						)}
					</p>
					<span className="ml-auto font-sans">
						<ExportMenu
							query={running || ran === null || ran.plan !== null ? null : ran}
						/>
					</span>
					{running || ran === null ? null : (
						<span title="Time this statement spent in the lane">
							{Math.round(ran.durationMs)}ms
						</span>
					)}
				</div>

				<div className="flex min-h-0 flex-1 flex-col">
					{running ? (
						<Running />
					) : ran === null ? (
						<Idle>Nothing has run yet. Results appear here.</Idle>
					) : ran.plan === null ? (
						<ResultsGrid query={ran} />
					) : (
						<ExplainTree key={ran.id} plan={ran.plan} />
					)}
				</div>
			</div>
		</div>
	);
}
