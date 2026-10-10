"use client";

import { useId, useRef, useState, type KeyboardEvent } from "react";

import { cn } from "@/components/landing/kit/cn";

import type { RenderedOutput } from "./render-output";

const TABS = [
	{ id: "postgres", label: "PostgreSQL" },
	{ id: "mysql", label: "MySQL" },
	{ id: "migration", label: "Migration" },
] as const;

type TabId = (typeof TABS)[number]["id"];

const PANEL_CLASS =
	"schema-playground__panel scrollbar-subtle @container min-h-0 flex-1 overflow-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-fd-ring";

function Code({ html }: { html: string }) {
	return (
		<div
			className="schema-playground__code"
			dangerouslySetInnerHTML={{ __html: html }}
		/>
	);
}

function Migration({ migration }: { migration: RenderedOutput["migration"] }) {
	if (migration.upToDate && migration.refusals.length === 0)
		return (
			<div className="flex h-full flex-col items-center justify-center gap-1 px-6 text-center">
				<p className="text-sm font-medium text-fd-foreground">No changes</p>
				<p className="max-w-[18rem] text-sm text-pretty text-fd-muted-foreground">
					Edits to schema.ts show here as migration statements.
				</p>
			</div>
		);
	return (
		<div className="flex min-w-max flex-col">
			{migration.html ? <Code html={migration.html} /> : null}
			{migration.refusals.length > 0 ? (
				<ul
					aria-label="Refused changes"
					className={cn(
						"sticky left-0 flex w-[100cqw] flex-col gap-2 px-4 pb-4",
						migration.html ? "" : "pt-4",
					)}
				>
					{migration.refusals.map((refusal, at) => (
						<li
							key={at}
							className="flex flex-col gap-1 rounded-lg border border-[var(--senly-color-warning)] bg-[var(--senly-color-warning-subtle)] px-3 py-2.5 text-sm text-[var(--senly-color-warning-subtle-foreground)]"
						>
							<div className="flex flex-wrap items-center gap-2">
								<span className="rounded-sm bg-[var(--senly-color-warning)] px-1.5 py-px text-xs font-medium text-[var(--senly-color-warning-foreground)]">
									Refused
								</span>
								<code className="font-mono text-xs">
									{refusal.column
										? `${refusal.table}.${refusal.column}`
										: refusal.table}
								</code>
							</div>
							<p className="text-pretty">{refusal.reason}</p>
						</li>
					))}
				</ul>
			) : null}
		</div>
	);
}

/** PostgreSQL, MySQL and Migration tabs over the latest valid output. */
export function SchemaOutput({
	output,
	stale,
}: {
	output: RenderedOutput;
	/** The source has an error, so the panels show the last valid output. */
	stale: boolean;
}) {
	const baseId = useId();
	const [tab, setTab] = useState<TabId>("postgres");
	const tabRefs = useRef<Partial<Record<TabId, HTMLButtonElement | null>>>({});

	function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		const at = TABS.findIndex((entry) => entry.id === tab);
		const last = TABS.length - 1;
		const next =
			event.key === "ArrowRight"
				? at === last
					? 0
					: at + 1
				: event.key === "ArrowLeft"
					? at === 0
						? last
						: at - 1
					: event.key === "Home"
						? 0
						: event.key === "End"
							? last
							: null;
		if (next === null) return;
		event.preventDefault();
		const id = TABS[next]?.id ?? "postgres";
		setTab(id);
		tabRefs.current[id]?.focus();
	}

	const counts: Record<TabId, number | null> = {
		postgres: null,
		mysql: null,
		migration:
			output.migration.statements + output.migration.refusals.length || null,
	};

	return (
		<div className="flex h-full min-h-0 flex-col">
			<div className="flex min-h-11 shrink-0 items-center justify-between gap-3 border-b border-fd-border pr-4">
				<div
					role="tablist"
					aria-label="Generated SQL"
					onKeyDown={onKeyDown}
					className="schema-playground__tabs scrollbar-none flex min-w-0 overflow-x-auto pl-1"
				>
					{TABS.map((entry) => {
						const selected = entry.id === tab;
						const count = counts[entry.id];
						return (
							<button
								key={entry.id}
								ref={(node) => {
									tabRefs.current[entry.id] = node;
								}}
								id={`${baseId}-tab-${entry.id}`}
								type="button"
								role="tab"
								aria-selected={selected}
								aria-controls={`${baseId}-panel-${entry.id}`}
								tabIndex={selected ? 0 : -1}
								onClick={() => setTab(entry.id)}
								className="group relative inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-sm px-3 font-mono text-xs text-fd-muted-foreground transition-[color] hover:text-fd-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-fd-ring aria-selected:text-fd-foreground motion-reduce:transition-none"
							>
								{entry.label}{" "}
								{count === null ? null : (
									<span className="rounded-sm bg-fd-muted px-1 tabular-nums">
										{count}
									</span>
								)}
								{selected ? (
									<span
										aria-hidden="true"
										className="absolute inset-x-3 bottom-0 h-px bg-brand group-focus-visible:invisible"
									/>
								) : null}
							</button>
						);
					})}
				</div>
				{stale ? (
					<span className="shrink-0 text-xs text-fd-muted-foreground">
						Last valid<span className="hidden sm:inline"> output</span>
					</span>
				) : null}
			</div>
			{TABS.map((entry) => (
				<div
					key={entry.id}
					id={`${baseId}-panel-${entry.id}`}
					role="tabpanel"
					aria-labelledby={`${baseId}-tab-${entry.id}`}
					data-output={entry.id}
					hidden={entry.id !== tab}
					tabIndex={0}
					className={PANEL_CLASS}
				>
					{entry.id === "migration" ? (
						<Migration migration={output.migration} />
					) : (
						<Code html={output[entry.id]} />
					)}
				</div>
			))}
		</div>
	);
}
