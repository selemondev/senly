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

/** Indent per level: deep enough to read, tight enough for 12 levels. */
const INDENT = 14;
/** The 24px chevron (or leaf spacer) plus the label's 4px gap, so detail lines start under the node name. */
const NAME_OFFSET = 28;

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

	// A new plan has new paths, so the old folds no longer apply.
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

	// Clamped at render because a fold can remove the focused row.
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
								<span className="db-explain__node">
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
									<span className="db-explain__name" title={row.label}>
										{row.label}
									</span>
								</span>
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
									style={{
										paddingLeft: `${row.depth * INDENT + NAME_OFFSET}px`,
									}}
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
