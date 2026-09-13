/**
 * The plan tree's arithmetic, kept out of the component so it can be proven
 * without a DOM.
 *
 * Three numbers do the work. `actualMs` is inclusive wall time — the
 * connector already multiplied postgres' per-loop `Actual Total Time` by
 * `Actual Loops` — so a node's own cost is that minus its children's, and
 * that is what "expensive" means in a plan: ranking by inclusive time always
 * answers "the root". `rowsPlanned` and `rowsActual` stay per-loop exactly as
 * postgres reports them, so their ratio is the estimate error and nothing
 * else.
 */
import { explainNodeSchema } from "../../../../../src/lanes/database/contract";
import type {
	ExplainNode,
	StatementResult,
} from "../../../../../src/lanes/database/contract";

/** An order of magnitude: the divergence an EXPLAIN reader is hunting for. */
export const MISESTIMATE_FACTOR = 10;
/** A plan this size or smaller opens whole. */
export const AUTO_COLLAPSE_ROWS = 40;
/** Below this share of the run, a subtree is folded rather than scrolled. */
export const AUTO_COLLAPSE_SHARE = 0.01;

const COUNT = new Intl.NumberFormat();
const COST = new Intl.NumberFormat(undefined, {
	minimumFractionDigits: 2,
	maximumFractionDigits: 2,
});

const explainNodesSchema = explainNodeSchema.array();

export type ExplainMisestimate = "none" | "over" | "under";

export type ExplainRow = {
	/** Index path — `"0.1.0"` — stable across folds, and the React key. */
	path: string;
	depth: number;
	label: string;
	detail: string[];
	costTotal: number | null;
	rowsPlanned: number | null;
	rowsActual: number | null;
	/** Inclusive time, loops included. */
	actualMs: number | null;
	/** Inclusive time less the children's: this node's own cost. */
	selfMs: number | null;
	selfShare: number;
	subtreeShare: number;
	misestimate: ExplainMisestimate;
	misestimateFactor: number | null;
	childCount: number;
	/** Descendants this row is standing in for while folded. */
	hiddenCount: number;
	collapsed: boolean;
	slowest: boolean;
};

export type ExplainView = {
	rows: ExplainRow[];
	totalMs: number | null;
	slowestPath: string | null;
	hiddenCount: number;
};

export type CollapseLimits = { maxRows: number; minShare: number };

export type TreeIntent = {
	kind: "move" | "expand" | "collapse";
	path: string;
};

/**
 * The plan as it arrives: `kind: "explain"` carries one row of one cell, and
 * that cell is the node array the connector's `parseExplainJson` produced.
 * It is validated here rather than trusted, because this is where a wire
 * value becomes a domain value and because a connector from another release
 * could send something else. A payload that does not validate returns `null`
 * and the caller shows the statement as the json it is.
 */
export const explainNodes = (
	statement: StatementResult,
): ExplainNode[] | null => {
	if (statement.kind !== "explain") return null;
	const cell = statement.rows[0]?.[0];
	if (cell === undefined) return null;
	const parsed = explainNodesSchema.safeParse(cell);
	return parsed.success ? parsed.data : null;
};

/**
 * A materialized CTE is the one branch postgres charges twice: its time is
 * reported on the producing `InitPlan` *and* inside the `CTE Scan` that
 * reads it, so subtracting both leaves the parent that did the work at zero.
 * The test is the `CTE …` subplan name and nothing broader — a scalar
 * `InitPlan` and a correlated `SubPlan` are each counted once, and excluding
 * those would invent self time the node never spent. The root carries no
 * `Parent Relationship` key at all, hence the null-safe call.
 */
const isMaterializedCte = (node: ExplainNode): boolean =>
	node.subplanName?.startsWith("CTE ") === true;

const childMs = (node: ExplainNode): number => {
	let total = 0;
	for (const child of node.children) {
		if (isMaterializedCte(child)) continue;
		total += child.actualMs ?? 0;
	}
	return total;
};

/**
 * Clamped at zero: postgres rounds every node's time to three decimals, so a
 * parent can land a few microseconds under the sum of its children without
 * anything being wrong.
 */
const selfMsOf = (node: ExplainNode): number | null =>
	node.actualMs === null ? null : Math.max(0, node.actualMs - childMs(node));

export const planTotalMs = (nodes: ExplainNode[]): number | null => {
	let total = 0;
	let measured = false;
	for (const node of nodes) {
		if (node.actualMs === null) continue;
		total += node.actualMs;
		measured = true;
	}
	return measured ? total : null;
};

type Visit = {
	node: ExplainNode;
	path: string;
	depth: number;
	descendants: number;
};

const walk = (
	nodes: ExplainNode[],
	prefix: string,
	depth: number,
	into: Visit[],
): number => {
	let count = 0;
	nodes.forEach((node, index) => {
		const path = prefix === "" ? String(index) : `${prefix}.${index}`;
		const visit: Visit = { node, path, depth, descendants: 0 };
		into.push(visit);
		visit.descendants = walk(node.children, path, depth + 1, into);
		count += 1 + visit.descendants;
	});
	return count;
};

/** Pre-order, which is plan order: the order the tree renders in. */
const visitPlan = (nodes: ExplainNode[]): Visit[] => {
	const visits: Visit[] = [];
	walk(nodes, "", 0, visits);
	return visits;
};

/** True when a strict ancestor of `path` is folded. */
const isHidden = (path: string, collapsed: Record<string, true>): boolean => {
	let cut = path.lastIndexOf(".");
	while (cut > 0) {
		if (collapsed[path.slice(0, cut)] === true) return true;
		cut = path.lastIndexOf(".", cut - 1);
	}
	return false;
};

/**
 * The node that spent the most time on itself. Ties go to the first in plan
 * order, which is the shallowest and leftmost — the one a reader scanning
 * downwards meets first.
 */
export const slowestPath = (nodes: ExplainNode[]): string | null => {
	let best: string | null = null;
	let bestMs = -1;
	for (const visit of visitPlan(nodes)) {
		const self = selfMsOf(visit.node);
		if (self === null || self <= bestMs) continue;
		bestMs = self;
		best = visit.path;
	}
	return best;
};

export const misestimateOf = (
	node: ExplainNode,
): { verdict: ExplainMisestimate; factor: number | null } => {
	const planned = node.rowsPlanned;
	const actual = node.rowsActual;
	// Postgres never plans fewer than one row, so a zero or absent estimate is
	// a node without an estimate rather than an infinite error.
	if (planned === null || actual === null || planned <= 0) {
		return { verdict: "none", factor: null };
	}
	if (actual >= planned * MISESTIMATE_FACTOR) {
		return { verdict: "under", factor: Math.round(actual / planned) };
	}
	if (actual * MISESTIMATE_FACTOR <= planned) {
		return {
			verdict: "over",
			factor: Math.round(planned / Math.max(actual, 1)),
		};
	}
	return { verdict: "none", factor: null };
};

/**
 * What a big plan opens as. Nothing is hidden from a plan that already fits;
 * past that, whole subtrees accounting for under 1% of the run fold — never a
 * depth cut, because depth is where the expensive leaf lives, and never the
 * branch holding the slowest node, so the one row the reader came for is
 * always on screen. If 1% is not enough to get under the cap the rest
 * scrolls: hiding a node that cost real time would be worse.
 *
 * A plan taken without ANALYZE opens whole whatever its size: with nothing
 * measured every share is zero and the slowest-node guard has no node to
 * protect, so folding by cost would fold the root and hide the plan behind a
 * single `+N nodes · 0.0%` row.
 */
export const defaultCollapsedPaths = (
	nodes: ExplainNode[],
	limits: CollapseLimits = {
		maxRows: AUTO_COLLAPSE_ROWS,
		minShare: AUTO_COLLAPSE_SHARE,
	},
): Record<string, true> => {
	const visits = visitPlan(nodes);
	if (visits.length <= limits.maxRows) return {};
	const total = planTotalMs(nodes);
	if (total === null || total <= 0) return {};
	const slowest = slowestPath(nodes);
	const collapsed: Record<string, true> = {};
	for (const visit of visits) {
		if (visit.descendants === 0) continue;
		if (slowest !== null && slowest.startsWith(`${visit.path}.`)) continue;
		// An already-folded ancestor hides this one; a second entry would
		// linger when the reader expands that ancestor.
		if (isHidden(visit.path, collapsed)) continue;
		const share = (visit.node.actualMs ?? 0) / total;
		if (share < limits.minShare) collapsed[visit.path] = true;
	}
	return collapsed;
};

/** Every branch `Collapse all` folds: the roots stay open. */
export const collapsiblePaths = (
	nodes: ExplainNode[],
): Record<string, true> => {
	const collapsible: Record<string, true> = {};
	for (const visit of visitPlan(nodes)) {
		if (visit.depth > 0 && visit.node.children.length > 0) {
			collapsible[visit.path] = true;
		}
	}
	return collapsible;
};

export const explainView = (
	nodes: ExplainNode[],
	collapsed: Record<string, true>,
): ExplainView => {
	const total = planTotalMs(nodes);
	const divisor = total === null || total <= 0 ? 0 : total;
	const slowest = slowestPath(nodes);
	const rows: ExplainRow[] = [];
	let hidden = 0;

	for (const visit of visitPlan(nodes)) {
		if (isHidden(visit.path, collapsed)) {
			hidden += 1;
			continue;
		}
		const self = selfMsOf(visit.node);
		const folded = visit.descendants > 0 && collapsed[visit.path] === true;
		const misestimate = misestimateOf(visit.node);
		rows.push({
			path: visit.path,
			depth: visit.depth,
			label: visit.node.label,
			detail: visit.node.detail,
			costTotal: visit.node.costTotal,
			rowsPlanned: visit.node.rowsPlanned,
			rowsActual: visit.node.rowsActual,
			actualMs: visit.node.actualMs,
			selfMs: self,
			selfShare: divisor === 0 || self === null ? 0 : self / divisor,
			subtreeShare: divisor === 0 ? 0 : (visit.node.actualMs ?? 0) / divisor,
			misestimate: misestimate.verdict,
			misestimateFactor: misestimate.factor,
			childCount: visit.node.children.length,
			hiddenCount: folded ? visit.descendants : 0,
			collapsed: folded,
			slowest: visit.path === slowest,
		});
	}

	return {
		rows,
		totalMs: total,
		slowestPath: slowest,
		hiddenCount: hidden,
	};
};

/**
 * The tree's keyboard model as a function of the visible rows, so it is
 * proven here rather than clicked at. It mirrors the grid's own switch
 * (components/data-grid.tsx:352-383) and the standard tree bindings.
 */
export const treeKeyIntent = (
	rows: ExplainRow[],
	path: string,
	key: string,
): TreeIntent | null => {
	const at = rows.findIndex((row) => row.path === path);
	const row = rows[at];
	if (at < 0 || row === undefined) return null;

	const move = (index: number): TreeIntent | null => {
		const target = rows[Math.min(Math.max(index, 0), rows.length - 1)];
		return target === undefined ? null : { kind: "move", path: target.path };
	};

	switch (key) {
		case "ArrowDown":
			return move(at + 1);
		case "ArrowUp":
			return move(at - 1);
		case "Home":
			return move(0);
		case "End":
			return move(rows.length - 1);
		case "ArrowRight":
			if (row.childCount === 0) return null;
			return row.collapsed ? { kind: "expand", path: row.path } : move(at + 1);
		case "ArrowLeft": {
			if (row.childCount > 0 && !row.collapsed) {
				return { kind: "collapse", path: row.path };
			}
			const cut = row.path.lastIndexOf(".");
			if (cut <= 0) return null;
			const parent = row.path.slice(0, cut);
			const parentAt = rows.findIndex((candidate) => candidate.path === parent);
			return parentAt < 0 ? null : move(parentAt);
		}
		default:
			return null;
	}
};

/**
 * Precision follows magnitude: a fast index probe really does take 0.017ms,
 * and rounding would print a plan's cheapest half as `0`.
 */
export const formatMs = (ms: number | null): string => {
	if (ms === null) return "—";
	if (ms < 1) return ms.toFixed(3);
	if (ms < 100) return ms.toFixed(2);
	return String(Math.round(ms));
};

export const formatPlanRows = (rows: number | null): string =>
	rows === null ? "—" : COUNT.format(rows);

export const formatCost = (cost: number | null): string =>
	cost === null ? "—" : COST.format(cost);

/** The chip's sentence — the divergence, in words rather than in a ratio. */
export const misestimateLabel = (row: ExplainRow): string | null => {
	if (row.misestimate === "none" || row.misestimateFactor === null) return null;
	const factor = COUNT.format(row.misestimateFactor);
	return row.misestimate === "under"
		? `${factor}× more rows than planned`
		: `${factor}× fewer rows than planned`;
};
