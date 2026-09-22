/**
 * EXPLAIN ANALYZE as a tree, which is the only shape the numbers mean
 * anything in: a node's cost is what its children did not spend.
 *
 * Three signals, in weight order — self time as text, self time as a bar, and
 * one `slowest` chip — plus the estimate error in words, because a node whose
 * actual row count is an order of magnitude off its plan is the single most
 * useful line in a plan. Nothing is reordered: plan order is the plan.
 *
 * Every number and every fold decision comes from `explain-view.ts`.
 */
import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import { ChevronDown, ChevronRight, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, ReactElement } from "react";

import type { ExplainNode } from "../../../../../src/lanes/database/contract";
import {
	collapsiblePaths,
	defaultCollapsedPaths,
	explainView,
	formatCost,
	formatMs,
	formatPlanRows,
	misestimateLabel,
	treeKeyIntent,
} from "./explain-view";

import "./explain-tree.css";

/** Indent per level, in px: deep enough to read, tight enough for 12 levels. */
const INDENT = 14;

export const ExplainTree = ({
	nodes,
}: {
	nodes: ExplainNode[];
}): ReactElement => {
	const treeId = useId();
	const [collapsed, setCollapsed] = useState<Record<string, true>>(() =>
		defaultCollapsedPaths(nodes),
	);
	const [focused, setFocused] = useState<string | null>(null);

	// A new plan is a new set of paths; the old folds would name branches this
	// plan does not have.
	useEffect(() => {
		setCollapsed(defaultCollapsedPaths(nodes));
		setFocused(null);
	}, [nodes]);

	const view = useMemo(() => explainView(nodes, collapsed), [nodes, collapsed]);

	const expand = useCallback((path: string) => {
		setCollapsed((current) => {
			const next: Record<string, true> = {};
			for (const key of Object.keys(current)) {
				if (key !== path) next[key] = true;
			}
			return next;
		});
	}, []);

	const collapse = useCallback((path: string) => {
		setCollapsed((current) => ({ ...current, [path]: true }));
	}, []);

	// Clamped at render: a fold can remove the focused row, and re-deriving is
	// cheaper and more truthful than a state round-trip.
	const active =
		focused !== null && view.rows.some((row) => row.path === focused)
			? focused
			: (view.rows[0]?.path ?? null);

	const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
		if (active === null) return;
		const intent = treeKeyIntent(view.rows, active, event.key);
		if (intent === null) return;
		event.preventDefault();
		if (intent.kind === "move") setFocused(intent.path);
		else if (intent.kind === "expand") expand(intent.path);
		else collapse(intent.path);
	};

	return (
		<div className="db-explain">
			<div className="db-explain__head">
				<span className="db-explain__total">
					{formatMs(view.totalMs)}ms total
				</span>
				{view.hiddenCount === 0 ? null : (
					<span className="db-explain__folded-count">
						{view.hiddenCount} cheap nodes folded
					</span>
				)}
				<div className="db-explain__actions">
					<Button
						variant="ghost"
						size="xs"
						onClick={() => setCollapsed({})}
						disabled={view.hiddenCount === 0}
					>
						Expand all
					</Button>
					<Button
						variant="ghost"
						size="xs"
						onClick={() => setCollapsed(collapsiblePaths(nodes))}
					>
						Collapse all
					</Button>
				</div>
			</div>

			{/* Focus lives on the container and `aria-activedescendant` names
			    the row, the pattern the grid uses for its active cell. */}
			<div
				className="db-explain__rows"
				role="tree"
				aria-label="Query plan"
				tabIndex={0}
				aria-activedescendant={
					active === null ? undefined : `${treeId}-${active}`
				}
				onKeyDown={onKeyDown}
			>
				{/* In the scroller, so a pane narrower than the columns scrolls
				    the legend sideways with the rows it labels. */}
				<div className="db-explain__legend" aria-hidden="true">
					<span>Node</span>
					<span>rows planned → actual</span>
					<span>self time</span>
					<span>cost</span>
				</div>
				{view.rows.map((row) => {
					const misestimate = misestimateLabel(row);
					const share = Math.round(row.selfShare * 100);
					return (
						<div
							key={row.path}
							id={`${treeId}-${row.path}`}
							role="treeitem"
							aria-level={row.depth + 1}
							aria-expanded={row.childCount === 0 ? undefined : !row.collapsed}
							className="db-explain__row"
							data-active={row.path === active}
							data-worst={row.slowest}
							data-misestimate={row.misestimate}
							onClick={() => setFocused(row.path)}
						>
							<span
								className="db-explain__label"
								style={{ paddingLeft: `${row.depth * INDENT}px` }}
							>
								{row.childCount === 0 ? (
									<span className="db-explain__leaf" aria-hidden="true" />
								) : (
									<Button
										variant="ghost"
										size="icon-xs"
										className="db-explain__chevron"
										aria-label={
											row.collapsed
												? `Expand ${row.label}`
												: `Collapse ${row.label}`
										}
										onClick={(event) => {
											event.stopPropagation();
											if (row.collapsed) expand(row.path);
											else collapse(row.path);
										}}
									>
										{row.collapsed ? (
											<ChevronRight size={13} aria-hidden="true" />
										) : (
											<ChevronDown size={13} aria-hidden="true" />
										)}
									</Button>
								)}
								<span className="db-explain__name">{row.label}</span>
								{row.slowest ? (
									<Badge variant="outline" className="db-explain__slowest">
										slowest
									</Badge>
								) : null}
								{misestimate === null ? null : (
									<Badge
										variant="destructive"
										className="db-explain__misestimate"
										title={`The planner expected ${formatPlanRows(row.rowsPlanned)} rows here; ${formatPlanRows(row.rowsActual)} came back.`}
									>
										<TriangleAlert size={11} aria-hidden="true" />
										{misestimate}
									</Badge>
								)}
								{row.hiddenCount === 0 ? null : (
									<span className="db-explain__folded">
										+{row.hiddenCount} nodes ·{" "}
										{(row.subtreeShare * 100).toFixed(1)}%
									</span>
								)}
							</span>

							<span className="db-explain__estimate">
								{formatPlanRows(row.rowsPlanned)} →{" "}
								{formatPlanRows(row.rowsActual)}
							</span>

							<span className="db-explain__time">
								{/* Background only: the number beside it is always the
								    carrier of the value, never this fill. */}
								<span
									className="db-explain__bar"
									aria-hidden="true"
									style={{ width: `${share}%` }}
								/>
								<span className="db-explain__ms">{formatMs(row.selfMs)}ms</span>
								<span className="db-explain__share">{share}%</span>
							</span>

							<span className="db-explain__cost">
								{formatCost(row.costTotal)}
							</span>

							{row.collapsed || row.detail.length === 0 ? null : (
								<span
									className="db-explain__detail"
									style={{ paddingLeft: `${row.depth * INDENT + 26}px` }}
								>
									{row.detail.map((line) => (
										<span key={line} className="db-explain__detail-line">
											{line}
										</span>
									))}
								</span>
							)}
						</div>
					);
				})}
			</div>
		</div>
	);
};
