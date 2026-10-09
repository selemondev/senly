"use client";

import { useId, useMemo, useState } from "react";
import type { KeyboardEvent } from "react";

import { cn } from "@/components/landing/kit/cn";

import type { PlanNode } from "../types";
import { Icon } from "../ui";

const INDENT = 14;
const COUNT = new Intl.NumberFormat("en-US");

/** Matches Studio: precision follows magnitude so a 0.017ms probe doesn't print as `0`. */
function formatMs(ms: number): string {
	if (ms < 1) return ms.toFixed(3);
	if (ms < 100) return ms.toFixed(2);
	return String(Math.round(ms));
}

interface Visit {
	node: PlanNode;
	path: string;
	depth: number;
	descendants: number;
}

function walk(
	nodes: readonly PlanNode[],
	prefix: string,
	depth: number,
	into: Visit[],
): number {
	let count = 0;
	nodes.forEach((node, index) => {
		const path = prefix === "" ? String(index) : `${prefix}.${index}`;
		const visit: Visit = { node, path, depth, descendants: 0 };
		into.push(visit);
		visit.descendants = walk(node.children, path, depth + 1, into);
		count += 1 + visit.descendants;
	});
	return count;
}

/** `ms` is inclusive, as in EXPLAIN ANALYZE, so a node's own time is what its children don't account for. */
function selfMs(node: PlanNode): number {
	const children = node.children.reduce((sum, child) => sum + child.ms, 0);
	return Math.max(0, node.ms - children);
}

function isHidden(path: string, collapsed: Record<string, true>): boolean {
	let cut = path.lastIndexOf(".");
	while (cut > 0) {
		if (collapsed[path.slice(0, cut)]) return true;
		cut = path.lastIndexOf(".", cut - 1);
	}
	return false;
}

interface Row {
	path: string;
	depth: number;
	node: PlanNode;
	self: number;
	share: number;
	childCount: number;
	hiddenCount: number;
	collapsed: boolean;
	slowest: boolean;
}

function planRows(
	visits: readonly Visit[],
	total: number,
	collapsed: Record<string, true>,
) {
	let slowest = "";
	let slowestMs = -1;
	for (const visit of visits) {
		const self = selfMs(visit.node);
		if (self > slowestMs) {
			slowestMs = self;
			slowest = visit.path;
		}
	}
	const rows: Row[] = [];
	let hidden = 0;
	for (const visit of visits) {
		if (isHidden(visit.path, collapsed)) {
			hidden += 1;
			continue;
		}
		const self = selfMs(visit.node);
		const folded = visit.descendants > 0 && collapsed[visit.path] === true;
		rows.push({
			path: visit.path,
			depth: visit.depth,
			node: visit.node,
			self,
			share: total > 0 ? self / total : 0,
			childCount: visit.node.children.length,
			hiddenCount: folded ? visit.descendants : 0,
			collapsed: folded,
			slowest: visit.path === slowest,
		});
	}
	return { rows, hidden };
}

const GRID =
	"grid grid-cols-[minmax(12rem,1fr)_4rem_6.5rem_7rem] items-center gap-x-2 px-2 min-w-[calc(12rem+4rem+6.5rem+7rem+1.5rem+1rem)]";

const SMALL_BUTTON =
	"inline-flex h-6 items-center rounded-md px-2 text-[10.5px] text-fd-foreground hover:bg-fd-muted disabled:pointer-events-none disabled:text-fd-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";

export function ExplainTree({ plan }: { plan: PlanNode }) {
	const treeId = useId();
	const [collapsed, setCollapsed] = useState<Record<string, true>>({});
	const [focused, setFocused] = useState<string | null>(null);

	const visits = useMemo(() => {
		const into: Visit[] = [];
		walk([plan], "", 0, into);
		return into;
	}, [plan]);
	const { rows, hidden } = useMemo(
		() => planRows(visits, plan.ms, collapsed),
		[visits, plan.ms, collapsed],
	);

	const active =
		focused !== null && rows.some((row) => row.path === focused)
			? focused
			: (rows[0]?.path ?? null);

	const expand = (path: string) =>
		setCollapsed((current) => {
			const next: Record<string, true> = {};
			for (const key of Object.keys(current))
				if (key !== path) next[key] = true;
			return next;
		});
	const collapse = (path: string) =>
		setCollapsed((current) => ({ ...current, [path]: true }));
	const collapseAll = () => {
		const next: Record<string, true> = {};
		for (const visit of visits) {
			if (visit.depth > 0 && visit.node.children.length > 0)
				next[visit.path] = true;
		}
		setCollapsed(next);
	};

	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		const at = rows.findIndex((row) => row.path === active);
		const row = rows[at];
		if (row === undefined) return;
		const move = (index: number) =>
			setFocused(
				rows[Math.min(Math.max(index, 0), rows.length - 1)]?.path ?? null,
			);
		switch (event.key) {
			case "ArrowDown":
				move(at + 1);
				break;
			case "ArrowUp":
				move(at - 1);
				break;
			case "Home":
				move(0);
				break;
			case "End":
				move(rows.length - 1);
				break;
			case "ArrowRight":
				if (row.childCount === 0) return;
				if (row.collapsed) expand(row.path);
				else move(at + 1);
				break;
			case "ArrowLeft": {
				if (row.childCount > 0 && !row.collapsed) {
					collapse(row.path);
					break;
				}
				const cut = row.path.lastIndexOf(".");
				if (cut <= 0) return;
				const parent = row.path.slice(0, cut);
				move(rows.findIndex((candidate) => candidate.path === parent));
				break;
			}
			default:
				return;
		}
		event.preventDefault();
	};

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex min-h-8 flex-none flex-wrap items-center gap-x-2 gap-y-1 border-b border-fd-border px-2 py-1">
				<span className="font-mono text-[10.5px] text-fd-muted-foreground tabular-nums">
					{formatMs(plan.ms)}ms total
				</span>
				{hidden === 0 ? null : (
					<span className="font-mono text-[10.5px] text-fd-muted-foreground tabular-nums">
						{hidden} nodes folded
					</span>
				)}
				<span className="ml-auto flex gap-1">
					<button
						type="button"
						className={SMALL_BUTTON}
						onClick={() => setCollapsed({})}
						disabled={hidden === 0}
					>
						Expand all
					</button>
					<button type="button" className={SMALL_BUTTON} onClick={collapseAll}>
						Collapse all
					</button>
				</span>
			</div>

			<div
				role="tree"
				aria-label="Query plan"
				tabIndex={0}
				aria-activedescendant={
					active === null ? undefined : `${treeId}-${active}`
				}
				onKeyDown={onKeyDown}
				className="min-h-0 flex-1 overflow-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand"
			>
				<div
					aria-hidden="true"
					className={cn(
						GRID,
						"sticky top-0 z-[1] h-6 border-b border-fd-border bg-fd-card text-[10px] text-fd-muted-foreground [&>:not(:first-child)]:text-right",
					)}
				>
					<span>Node</span>
					<span>rows</span>
					<span>self time</span>
					<span>cost</span>
				</div>
				{rows.map((row) => {
					const share = Math.round(row.share * 100);
					return (
						<div
							key={row.path}
							id={`${treeId}-${row.path}`}
							role="treeitem"
							aria-level={row.depth + 1}
							aria-expanded={row.childCount === 0 ? undefined : !row.collapsed}
							onClick={() => setFocused(row.path)}
							className={cn(
								GRID,
								"min-h-7 border-b border-fd-border text-[10.5px]",
								row.path === active && "bg-fd-muted",
							)}
						>
							<span
								className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5"
								style={{ paddingLeft: `${row.depth * INDENT}px` }}
							>
								{row.childCount === 0 ? (
									<span className="w-6 flex-none" aria-hidden="true" />
								) : (
									<button
										type="button"
										aria-label={
											row.collapsed
												? `Expand ${row.node.label}`
												: `Collapse ${row.node.label}`
										}
										onClick={(event) => {
											event.stopPropagation();
											if (row.collapsed) expand(row.path);
											else collapse(row.path);
										}}
										className="inline-flex size-6 flex-none items-center justify-center rounded-md text-fd-muted-foreground hover:bg-fd-muted hover:text-fd-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
									>
										<Icon
											name="chevron"
											className={cn(
												"motion-safe:transition-transform",
												row.collapsed && "-rotate-90",
											)}
										/>
									</button>
								)}
								<span className="min-w-0 truncate font-mono text-fd-foreground">
									{row.node.label}
								</span>
								{row.slowest ? (
									<span className="inline-flex h-[18px] flex-none items-center rounded border border-[var(--senly-color-warning-subtle-foreground)] px-1.5 text-[10px] font-medium text-[var(--senly-color-warning-subtle-foreground)]">
										slowest
									</span>
								) : null}
								{row.hiddenCount === 0 ? null : (
									<span className="truncate text-[10px] text-fd-muted-foreground">
										+{row.hiddenCount} nodes ·{" "}
										{plan.ms > 0
											? ((row.node.ms / plan.ms) * 100).toFixed(1)
											: "0.0"}
										%
									</span>
								)}
							</span>
							<span className="text-right font-mono text-fd-muted-foreground tabular-nums">
								{COUNT.format(row.node.rows)}
							</span>
							<span className="relative flex items-center justify-end gap-1.5 font-mono tabular-nums">
								<span
									aria-hidden="true"
									className="absolute bottom-[-3px] left-0 h-0.5 rounded-sm bg-[var(--senly-color-brand)]"
									style={{ width: `${share}%` }}
								/>
								<span className="relative text-fd-foreground">
									{formatMs(row.self)}ms
								</span>
								<span className="relative w-8 text-right text-fd-muted-foreground">
									{share}%
								</span>
							</span>
							<span className="truncate text-right font-mono text-fd-muted-foreground tabular-nums">
								{row.node.cost}
							</span>
						</div>
					);
				})}
			</div>
		</div>
	);
}
