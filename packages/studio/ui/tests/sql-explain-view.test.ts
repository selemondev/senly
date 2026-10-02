import { describe, expect, it } from "vitest";

import type {
	CellValue,
	ExplainNode,
	StatementResult,
} from "../../src/lanes/database/contract";
import {
	collapsiblePaths,
	defaultCollapsedPaths,
	explainNodes,
	explainView,
	formatCost,
	formatMs,
	formatPlanRows,
	misestimateLabel,
	misestimateOf,
	planTotalMs,
	slowestPath,
	treeKeyIntent,
} from "../src/routes/database/console/explain-view";

/**
 * `explain (analyze, format json) select c.region, count(*), sum(o.total_cents)
 *  from orders o join customers c on c.id = o.customer_id
 *  where c.region = 'KE' and o.total_cents > 100000 group by c.region`
 * on postgres 16, as the connector's parser hands it over.
 */
const HASH_JOIN: ExplainNode[] = [
	{
		label: "Aggregate",
		costTotal: 1025.95,
		rowsPlanned: 1,
		rowsActual: 1,
		actualMs: 17.804,
		parentRelationship: null,
		subplanName: null,
		detail: [
			"Strategy: Sorted",
			"Planning Time: 3.425 ms",
			"Execution Time: 18.725 ms",
		],
		children: [
			{
				label: "Hash Join",
				costTotal: 967.49,
				rowsPlanned: 11689,
				rowsActual: 11676,
				actualMs: 16.349,
				parentRelationship: null,
				subplanName: null,
				detail: ["Hash Cond: (o.customer_id = c.id)"],
				children: [
					{
						label: "Seq Scan on orders",
						costTotal: 755,
						rowsPlanned: 35080,
						rowsActual: 35038,
						actualMs: 7.213,
						parentRelationship: null,
						subplanName: null,
						detail: [
							"Filter: (total_cents > 100000)",
							"Rows Removed by Filter: 4962",
						],
						children: [],
					},
					{
						label: "Hash",
						costTotal: 99.5,
						rowsPlanned: 1666,
						rowsActual: 1666,
						actualMs: 1.489,
						parentRelationship: null,
						subplanName: null,
						detail: ["Peak Memory Usage: 82 kB"],
						children: [
							{
								label: "Seq Scan on customers",
								costTotal: 99.5,
								rowsPlanned: 1666,
								rowsActual: 1666,
								actualMs: 1.262,
								parentRelationship: null,
								subplanName: null,
								detail: [
									"Filter: (region = 'KE'::text)",
									"Rows Removed by Filter: 3334",
								],
								children: [],
							},
						],
					},
				],
			},
		],
	},
];

/**
 * The same database, joined the other way round so the inner side runs 13
 * times. `actualMs` here is already `Actual Total Time × Actual Loops`, which
 * is what makes the bitmap index scan the real cost of this plan.
 */
const NESTED_LOOP: ExplainNode[] = [
	{
		label: "Nested Loop",
		costTotal: 382.33,
		rowsPlanned: 1,
		rowsActual: 15,
		actualMs: 0.555,
		parentRelationship: null,
		subplanName: null,
		detail: [
			"Join Type: Inner",
			"Planning Time: 2.630 ms",
			"Execution Time: 0.725 ms",
		],
		children: [
			{
				label: "Index Scan using customers_pkey on customers",
				costTotal: 9.06,
				rowsPlanned: 13,
				rowsActual: 13,
				actualMs: 0.035,
				parentRelationship: null,
				subplanName: null,
				detail: [
					"Index Cond: (id < 40)",
					"Filter: (region = 'KE'::text)",
					"Rows Removed by Filter: 26",
				],
				children: [],
			},
			{
				label: "Bitmap Heap Scan on orders",
				costTotal: 28.7,
				rowsPlanned: 1,
				rowsActual: 1,
				actualMs: 0.429,
				parentRelationship: null,
				subplanName: null,
				detail: [
					"Loops: 13",
					"Recheck Cond: (c.id = customer_id)",
					"Filter: ((total_cents % '7'::bigint) = 3)",
					"Rows Removed by Filter: 7",
				],
				children: [
					{
						label: "Bitmap Index Scan using orders_customer_id_idx",
						costTotal: 4.04,
						rowsPlanned: 8,
						rowsActual: 8,
						actualMs: 0.221,
						parentRelationship: null,
						subplanName: null,
						detail: ["Loops: 13", "Index Cond: (customer_id = c.id)"],
						children: [],
					},
				],
			},
		],
	},
];

/** A partitioned scan: 62 nodes, 59 of which cost nothing between them. */
const PARTITIONED: ExplainNode[] = [
	{
		label: "Append",
		costTotal: 900,
		rowsPlanned: 590,
		rowsActual: 590,
		actualMs: 50,
		parentRelationship: null,
		subplanName: null,
		detail: [],
		children: [
			{
				label: "Seq Scan on events_hot",
				costTotal: 700,
				rowsPlanned: 100,
				rowsActual: 100,
				actualMs: 45,
				parentRelationship: null,
				subplanName: null,
				detail: [],
				children: [],
			},
			{
				label: "Append on events_cold",
				costTotal: 200,
				rowsPlanned: 490,
				rowsActual: 490,
				actualMs: 0.3,
				parentRelationship: null,
				subplanName: null,
				detail: [],
				children: Array.from({ length: 59 }, (_unused, index): ExplainNode => ({
					label: `Index Scan on events_p${index}`,
					costTotal: 4.2,
					rowsPlanned: 10,
					rowsActual: 10,
					actualMs: 0.005,
					parentRelationship: null,
					subplanName: null,
					detail: [],
					children: [],
				})),
			},
		],
	},
];

/**
 * A materialized CTE, as postgres 16 reports it: the producing branch hangs
 * off the parent as an `InitPlan` named `CTE big`, and its time is *also*
 * inside the `CTE Scan` that reads it. 18.782 + 21.956 + 2.115 = 42.85
 * against a parent of 26.268 — counting the CTE twice would leave the parent
 * with no self time at all.
 */
const CTE_PLAN: ExplainNode[] = [
	{
		label: "Hash Join",
		costTotal: 4210.5,
		rowsPlanned: 1200,
		rowsActual: 1187,
		actualMs: 26.268,
		parentRelationship: null,
		subplanName: null,
		detail: ["Hash Cond: (b.customer_id = c.id)"],
		children: [
			{
				label: "Aggregate",
				costTotal: 1980.25,
				rowsPlanned: 1200,
				rowsActual: 1187,
				actualMs: 18.782,
				parentRelationship: "InitPlan",
				subplanName: "CTE big",
				detail: [],
				children: [],
			},
			{
				label: "CTE Scan on big b",
				costTotal: 2400,
				rowsPlanned: 1200,
				rowsActual: 1187,
				actualMs: 21.956,
				parentRelationship: "Outer",
				subplanName: null,
				detail: [],
				children: [],
			},
			{
				label: "Hash",
				costTotal: 99.5,
				rowsPlanned: 1666,
				rowsActual: 1666,
				actualMs: 2.115,
				parentRelationship: "Inner",
				subplanName: null,
				detail: [],
				children: [],
			},
		],
	},
];

/**
 * A scalar `InitPlan`, which postgres counts exactly once: 6.163 inclusive
 * against a 6.058 child leaves 0.105 of real self time, and dropping it
 * would invent time the node never spent.
 */
const INIT_PLAN: ExplainNode[] = [
	{
		label: "Seq Scan on orders",
		costTotal: 1204.5,
		rowsPlanned: 40000,
		rowsActual: 40000,
		actualMs: 6.163,
		parentRelationship: null,
		subplanName: null,
		detail: ["Filter: (total_cents > $0)"],
		children: [
			{
				label: "Aggregate",
				costTotal: 108.3,
				rowsPlanned: 1,
				rowsActual: 1,
				actualMs: 6.058,
				parentRelationship: "InitPlan",
				subplanName: "InitPlan 1 (returns $0)",
				detail: [],
				children: [],
			},
		],
	},
];

/** The same 62 nodes as a plain `EXPLAIN`: no ANALYZE, nothing measured. */
const unmeasured = (node: ExplainNode): ExplainNode => ({
	...node,
	rowsActual: null,
	actualMs: null,
	children: node.children.map(unmeasured),
});
const UNANALYZED: ExplainNode[] = PARTITIONED.map(unmeasured);

const rowAt = (nodes: ExplainNode[], path: string) => {
	const row = explainView(nodes, {}).rows.find(
		(candidate) => candidate.path === path,
	);
	if (row === undefined) throw new Error(`no row at ${path}`);
	return row;
};

describe("planTotalMs", () => {
	it("takes the run's total from the root's inclusive time", () => {
		expect(planTotalMs(HASH_JOIN)).toBeCloseTo(17.804, 3);
	});

	it("has no total for a plan that was never analyzed", () => {
		expect(
			planTotalMs([
				{
					label: "Seq Scan on orders",
					costTotal: 755,
					rowsPlanned: 35080,
					rowsActual: null,
					actualMs: null,
					parentRelationship: null,
					subplanName: null,
					detail: [],
					children: [],
				},
			]),
		).toBeNull();
	});
});

describe("self time", () => {
	it("charges each node only the time its children did not spend", () => {
		// The root holds 17.804ms of inclusive time; 16.349 of it is the join's.
		expect(rowAt(HASH_JOIN, "0").selfMs).toBeCloseTo(1.455, 3);
		expect(rowAt(HASH_JOIN, "0.0").selfMs).toBeCloseTo(7.647, 3);
		expect(rowAt(HASH_JOIN, "0.0.0").selfMs).toBeCloseTo(7.213, 3);
		expect(rowAt(HASH_JOIN, "0.0.1").selfMs).toBeCloseTo(0.227, 3);
		expect(rowAt(HASH_JOIN, "0.0.1.0").selfMs).toBeCloseTo(1.262, 3);
	});

	it("adds up to the whole run, so the shares are a share of something", () => {
		const view = explainView(HASH_JOIN, {});
		let share = 0;
		for (const row of view.rows) share += row.selfShare;
		expect(share).toBeCloseTo(1, 6);
	});

	it("charges a materialized CTE to one parent, not to two", () => {
		// The CTE's 18.782ms is already inside the 21.956ms CTE Scan that
		// reads it. Subtracting both leaves the join at 0.0ms and drops the
		// node that did the joining out of the ranking entirely.
		const row = rowAt(CTE_PLAN, "0");
		expect(row.selfMs).toBeCloseTo(2.197, 3);
		expect(row.selfShare).toBeCloseTo(0.0836, 4);
	});

	it("still charges a scalar InitPlan, which postgres counts once", () => {
		// 6.163 inclusive against a 6.058 child: 0.105ms the scan really
		// spent. Excluding every InitPlan would invent 6.163ms here.
		expect(rowAt(INIT_PLAN, "0").selfMs).toBeCloseTo(0.105, 3);
	});
});

describe("slowestPath", () => {
	it("names the join, not the root that contains it", () => {
		// Ranking by inclusive time would always answer "the root".
		expect(slowestPath(HASH_JOIN)).toBe("0.0");
		expect(rowAt(HASH_JOIN, "0.0").slowest).toBe(true);
		expect(rowAt(HASH_JOIN, "0").slowest).toBe(false);
	});

	it("counts a 13-loop inner scan by the time it really spent", () => {
		// Per loop the bitmap index scan takes 0.017ms and looks like noise;
		// thirteen loops make it 0.221ms and the most expensive node here.
		expect(slowestPath(NESTED_LOOP)).toBe("0.1.0");
		expect(rowAt(NESTED_LOOP, "0.1.0").selfMs).toBeCloseTo(0.221, 3);
		expect(rowAt(NESTED_LOOP, "0").selfMs).toBeCloseTo(0.091, 3);
	});
});

describe("misestimateOf", () => {
	it("flags an order-of-magnitude underestimate and says how far off", () => {
		const root = NESTED_LOOP[0];
		if (root === undefined) throw new Error("fixture");
		expect(misestimateOf(root)).toEqual({ verdict: "under", factor: 15 });
		expect(misestimateLabel(rowAt(NESTED_LOOP, "0"))).toBe(
			"15× more rows than planned",
		);
	});

	it("leaves an estimate that was close enough alone", () => {
		// 11,689 planned against 11,676 actual is the planner doing its job.
		expect(rowAt(HASH_JOIN, "0.0").misestimate).toBe("none");
		expect(misestimateLabel(rowAt(HASH_JOIN, "0.0"))).toBeNull();
	});

	it("reports an overestimate when almost nothing came back", () => {
		expect(
			misestimateOf({
				label: "Index Scan on orders",
				costTotal: 8.3,
				rowsPlanned: 1200,
				rowsActual: 0,
				actualMs: 0.2,
				parentRelationship: null,
				subplanName: null,
				detail: [],
				children: [],
			}),
		).toEqual({ verdict: "over", factor: 1200 });
	});

	it("treats a missing estimate as missing, not as an error", () => {
		// Postgres never plans fewer than one row, so a zero means the field
		// was absent.
		expect(
			misestimateOf({
				label: "Result",
				costTotal: null,
				rowsPlanned: 0,
				rowsActual: 900,
				actualMs: 0.1,
				parentRelationship: null,
				subplanName: null,
				detail: [],
				children: [],
			}),
		).toEqual({ verdict: "none", factor: null });
	});
});

describe("defaultCollapsedPaths", () => {
	it("opens a plan that already fits, whole", () => {
		expect(defaultCollapsedPaths(HASH_JOIN)).toEqual({});
	});

	it("folds the cheap half of a 62-node partitioned plan by cost, not depth", () => {
		const collapsed = defaultCollapsedPaths(PARTITIONED);
		expect(collapsed).toEqual({ "0.1": true });

		const view = explainView(PARTITIONED, collapsed);
		expect(view.rows.map((row) => row.path)).toEqual(["0", "0.0", "0.1"]);
		expect(view.hiddenCount).toBe(59);
		// The folded row still says what it is hiding and what it cost.
		expect(rowAt(PARTITIONED, "0.1").subtreeShare).toBeCloseTo(0.006, 4);
		const folded = view.rows[2];
		if (folded === undefined) throw new Error("row");
		expect(folded.hiddenCount).toBe(59);
		expect(folded.collapsed).toBe(true);
	});

	it("never folds the branch holding the slowest node", () => {
		// With a 95% threshold the bitmap heap scan (77% of the run) would
		// fold — but the slowest node is inside it, so it stays open and the
		// only foldable branch in this plan is left alone.
		expect(
			defaultCollapsedPaths(NESTED_LOOP, { maxRows: 2, minShare: 0.95 }),
		).toEqual({});
	});

	it("opens a plan taken without ANALYZE, which has nothing to fold by", () => {
		// Every share is zero when nothing was measured, and the slowest-node
		// guard has no node to protect: folding by cost would fold the root
		// and show 62 unmeasured nodes as one "+61 nodes · 0.0%" row.
		expect(defaultCollapsedPaths(UNANALYZED)).toEqual({});
		const view = explainView(UNANALYZED, defaultCollapsedPaths(UNANALYZED));
		expect(view.rows).toHaveLength(62);
		expect(view.hiddenCount).toBe(0);
	});
});

describe("collapsiblePaths", () => {
	it("leaves the roots open, since collapsing one hides the whole plan", () => {
		expect(collapsiblePaths(HASH_JOIN)).toEqual({
			"0.0": true,
			"0.0.1": true,
		});
	});
});

describe("treeKeyIntent", () => {
	const rows = explainView(HASH_JOIN, {}).rows;

	it("walks the visible rows with the arrows and jumps with Home and End", () => {
		expect(treeKeyIntent(rows, "0.0", "ArrowDown")).toEqual({
			kind: "move",
			path: "0.0.0",
		});
		expect(treeKeyIntent(rows, "0.0", "ArrowUp")).toEqual({
			kind: "move",
			path: "0",
		});
		expect(treeKeyIntent(rows, "0.0", "End")).toEqual({
			kind: "move",
			path: "0.0.1.0",
		});
		expect(treeKeyIntent(rows, "0.0.1", "Home")).toEqual({
			kind: "move",
			path: "0",
		});
	});

	it("expands a folded node with ArrowRight and descends once it is open", () => {
		const folded = explainView(HASH_JOIN, { "0.0": true }).rows;
		expect(treeKeyIntent(folded, "0.0", "ArrowRight")).toEqual({
			kind: "expand",
			path: "0.0",
		});
		expect(treeKeyIntent(rows, "0.0", "ArrowRight")).toEqual({
			kind: "move",
			path: "0.0.0",
		});
	});

	it("collapses with ArrowLeft, then climbs to the parent", () => {
		expect(treeKeyIntent(rows, "0.0", "ArrowLeft")).toEqual({
			kind: "collapse",
			path: "0.0",
		});
		expect(treeKeyIntent(rows, "0.0.0", "ArrowLeft")).toEqual({
			kind: "move",
			path: "0.0",
		});
		// A folded root has nothing left to fold and no parent to climb to.
		const foldedRoot = explainView(HASH_JOIN, { "0": true }).rows;
		expect(treeKeyIntent(foldedRoot, "0", "ArrowLeft")).toBeNull();
	});

	it("stays put at the edges and ignores a key it does not own", () => {
		expect(treeKeyIntent(rows, "0", "ArrowUp")).toEqual({
			kind: "move",
			path: "0",
		});
		expect(treeKeyIntent(rows, "0", "a")).toBeNull();
		expect(treeKeyIntent(rows, "9.9", "ArrowDown")).toBeNull();
	});
});

describe("the display formatters", () => {
	it("keeps precision where postgres has it", () => {
		// A 0.017ms index probe is a real number; rounding prints it as 0.
		expect(formatMs(0.017)).toBe("0.017");
		expect(formatMs(7.647)).toBe("7.65");
		expect(formatMs(1025.4)).toBe("1025");
		expect(formatMs(null)).toBe("—");
	});

	it("says nothing rather than zero for a count or cost it does not have", () => {
		expect(formatPlanRows(35038)).toBe("35,038");
		expect(formatPlanRows(null)).toBe("—");
		expect(formatCost(1025.95)).toBe("1,025.95");
		expect(formatCost(null)).toBe("—");
	});
});

describe("explainNodes", () => {
	const explainStatement = (cell: CellValue): StatementResult => ({
		index: 0,
		startLine: 1,
		endLine: 1,
		sql: "explain (analyze, format json) select 1",
		kind: "explain",
		columns: ["plan"],
		columnTypes: [null],
		rows: [[cell]],
		rowCount: 1,
		truncated: false,
		tookMs: 2,
	});

	it("reads the node array out of the statement's single cell", () => {
		// Through json first, because that is what the cell is: a value the
		// connector serialised and the client parsed, not a typed object.
		const cell: CellValue = JSON.parse(JSON.stringify(NESTED_LOOP));
		const parsed = explainNodes(explainStatement(cell));
		expect(parsed?.[0]?.label).toBe("Nested Loop");
		expect(parsed?.[0]?.children).toHaveLength(2);
	});

	it("refuses a payload that is not a plan instead of inventing a tree", () => {
		expect(
			explainNodes(explainStatement({ Plan: { NodeType: "Seq Scan" } })),
		).toBeNull();
		expect(explainNodes(explainStatement("Seq Scan on orders"))).toBeNull();
	});

	it("has no plan to offer for a statement that returned rows", () => {
		expect(
			explainNodes({
				index: 0,
				startLine: 1,
				endLine: 1,
				sql: "select 1",
				kind: "rows",
				columns: ["one"],
				columnTypes: [null],
				rows: [[1]],
				rowCount: 1,
				truncated: false,
				tookMs: 1,
			}),
		).toBeNull();
	});
});
