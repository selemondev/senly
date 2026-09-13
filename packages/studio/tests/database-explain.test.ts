/**
 * Normalizing postgres' `FORMAT JSON` plans into the tree the console renders.
 *
 * The fixtures are postgres' own key names — `Node Type`, `Actual Total Time`,
 * `Shared Hit Blocks` — because that spelling is the whole correctness of this
 * parser. The subplan, sort and worker fixtures are trimmed copies of output
 * measured against PostgreSQL 16.15, not invented shapes.
 *
 * The payload arrives as `unknown` off a driver, so the cases that matter most
 * are the ones that are not a plan at all: the caller downgrades the statement
 * to `kind: "rows"` when this module rejects, and it can only do that for the
 * lane's own error type.
 */
import { describe, expect, it } from "vitest";

import { StudioDatabaseError } from "../src/lanes/database/errors";
import { parseExplainJson } from "../src/lanes/database/explain";

/** A plan node exactly as postgres' FORMAT JSON writes it. */
const seqScan = {
	"Node Type": "Seq Scan",
	"Relation Name": "console_notes",
	Alias: "n",
	"Total Cost": 22.7,
	"Plan Rows": 20,
	Filter: "(title = 'n1'::text)",
};

/**
 * The rejection the parser is contracted to throw. A foreign throw — a
 * `RangeError` out of a decoder that ran out of stack, say — is rethrown
 * rather than swallowed, because that is the failure this helper exists to
 * surface: the caller downgrades on `StudioDatabaseError` and nothing else.
 */
const rejectionOf = (parse: () => void): StudioDatabaseError => {
	try {
		parse();
	} catch (cause) {
		if (cause instanceof StudioDatabaseError) return cause;
		throw cause;
	}
	throw new Error("expected a rejection");
};

/** A `Plans` chain `depth` nodes deep, built by loop rather than by hand. */
type NestedPlan = { "Node Type": string; Plans?: NestedPlan[] };

const nestedPlan = (depth: number): Array<{ Plan: NestedPlan }> => {
	let plan: NestedPlan = { "Node Type": "Seq Scan" };
	for (let level = 1; level < depth; level += 1) {
		plan = { "Node Type": "Nested Loop", Plans: [plan] };
	}
	return [{ Plan: plan }];
};

describe("explain plans", () => {
	it("reads a plain FORMAT JSON plan with no actual rows", () => {
		const nodes = parseExplainJson([{ Plan: seqScan }]);

		expect(nodes).toEqual([
			{
				label: "Seq Scan on console_notes n",
				costTotal: 22.7,
				rowsPlanned: 20,
				rowsActual: null,
				actualMs: null,
				parentRelationship: null,
				subplanName: null,
				detail: ["Filter: (title = 'n1'::text)"],
				children: [],
			},
		]);
	});

	it("reads an ANALYZE plan and multiplies node time by its loops", () => {
		const nodes = parseExplainJson([
			{
				Plan: {
					"Node Type": "Index Scan",
					"Index Name": "console_notes_pkey",
					"Relation Name": "console_notes",
					Alias: "console_notes",
					"Total Cost": 8.3,
					"Plan Rows": 1,
					"Actual Rows": 2,
					"Actual Total Time": 0.25,
					"Actual Loops": 4,
					"Index Cond": "(id = 1)",
					"Rows Removed by Filter": 3,
					"Shared Hit Blocks": 12,
					"Shared Read Blocks": 1,
				},
				"Planning Time": 0.181,
				"Execution Time": 4.5,
			},
		]);

		expect(nodes[0]).toMatchObject({
			label: "Index Scan using console_notes_pkey on console_notes",
			costTotal: 8.3,
			rowsPlanned: 1,
			// Per-loop, exactly as postgres reports it.
			rowsActual: 2,
			// Inclusive wall time: 0.25ms per loop across 4 loops.
			actualMs: 1,
		});
		expect(nodes[0]?.detail).toEqual([
			"Index Cond: (id = 1)",
			"Rows Removed by Filter: 3",
			"Loops: 4",
			"Buffers: shared hit=12 read=1",
			"Planning Time: 0.181 ms",
			"Execution Time: 4.5 ms",
		]);
	});

	it("nests child plans", () => {
		const nodes = parseExplainJson([
			{
				Plan: {
					"Node Type": "Hash Join",
					"Join Type": "Inner",
					"Total Cost": 40,
					"Hash Cond": "(a.id = b.id)",
					Plans: [
						seqScan,
						{
							"Node Type": "Hash",
							Plans: [{ "Node Type": "Seq Scan", "Relation Name": "other" }],
						},
					],
				},
			},
		]);

		const root = nodes[0];
		expect(root?.label).toBe("Hash Join");
		expect(root?.detail).toEqual([
			"Join Type: Inner",
			"Hash Cond: (a.id = b.id)",
		]);
		expect(root?.children.map((child) => child.label)).toEqual([
			"Seq Scan on console_notes n",
			"Hash",
		]);
		expect(root?.children[1]?.children[0]?.label).toBe("Seq Scan on other");
	});

	it("refuses a payload that is not a plan", () => {
		// What text-format EXPLAIN puts in the column, and three other shapes.
		for (const payload of [
			"Seq Scan on console_notes  (cost=0.00..22.70 rows=20 width=8)",
			null,
			[],
			[{ NotAPlan: true }],
			{ Plan: { "Node Type": "Seq Scan" } },
		]) {
			expect(rejectionOf(() => parseExplainJson(payload)).code).toBe(
				"query_failed",
			);
		}
	});

	it("refuses a plan nested deeper than it reads, without a raw throw", () => {
		// A depth the recursive decoder cannot survive: left unguarded it
		// overflows the stack and the RangeError escapes, which would strand
		// the caller with no statement to show at all.
		expect(rejectionOf(() => parseExplainJson(nestedPlan(10_000))).code).toBe(
			"query_failed",
		);

		// Far deeper than a real plan, and still read: the cap refuses only
		// what no server produces.
		const deep = parseExplainJson(nestedPlan(200));
		expect(deep[0]?.label).toBe("Nested Loop");
	});

	it("names a materialized CTE branch after the subplan that produces it", () => {
		// Measured: `with big as (…) select … from big b1 join big b2 …` on
		// PostgreSQL 16.15. The producing branch is an InitPlan named after the
		// CTE; the two readers are CTE Scans that name it back.
		const nodes = parseExplainJson([
			{
				Plan: {
					"Node Type": "Merge Join",
					"Join Type": "Inner",
					"Total Cost": 1038.32,
					"Plan Rows": 20000,
					"Actual Total Time": 14.781,
					"Actual Rows": 2000,
					"Actual Loops": 1,
					"Merge Cond": "(b1.customer_id = b2.customer_id)",
					"Shared Hit Blocks": 109,
					"Shared Read Blocks": 0,
					Plans: [
						{
							"Node Type": "Aggregate",
							"Parent Relationship": "InitPlan",
							"Subplan Name": "CTE big",
							"Total Cost": 429.0,
							"Actual Total Time": 10.56,
							"Actual Loops": 1,
							"Group Key": ["orders.customer_id"],
						},
						{
							"Node Type": "Sort",
							"Parent Relationship": "Outer",
							"Total Cost": 154.66,
							"Actual Total Time": 12.462,
							"Actual Loops": 1,
							"Sort Key": ["b1.customer_id"],
							"Sort Method": "quicksort",
							"Sort Space Used": 49,
							"Sort Space Type": "Memory",
							Plans: [
								{
									"Node Type": "CTE Scan",
									"Parent Relationship": "Outer",
									"CTE Name": "big",
									Alias: "b1",
									"Total Cost": 40.0,
									"Actual Total Time": 11.607,
									"Actual Loops": 1,
								},
							],
						},
					],
				},
				"Planning Time": 1.026,
				"Execution Time": 15.39,
			},
		]);

		const root = nodes[0];
		// The root has no parent, and postgres omits the key entirely there.
		expect(root).toMatchObject({
			label: "Merge Join",
			parentRelationship: null,
			subplanName: null,
		});

		expect(root?.children[0]).toMatchObject({
			// Prefixed, as psql labels it: without this the branch renders as a
			// bare "Aggregate" and the reader cannot tell which CTE it builds.
			label: "CTE big — Aggregate",
			parentRelationship: "InitPlan",
			subplanName: "CTE big",
			actualMs: 10.56,
		});

		const sort = root?.children[1];
		expect(sort?.detail).toEqual([
			"Sort Key: b1.customer_id",
			"Sort Method: quicksort (Memory: 49kB)",
		]);
		// The reader names the CTE it scans, so the tree stays navigable.
		expect(sort?.children[0]).toMatchObject({
			label: "CTE Scan on big b1",
			parentRelationship: "Outer",
			subplanName: null,
		});
	});

	it("reports workers, an external sort and the temp blocks it spilled", () => {
		// Measured: `select amount from orders order by amount` with work_mem
		// at 64kB and parallelism forced, on PostgreSQL 16.15.
		const nodes = parseExplainJson([
			{
				Plan: {
					"Node Type": "Gather Merge",
					"Total Cost": 1045.1,
					"Plan Rows": 16666,
					"Actual Total Time": 26.515,
					"Actual Rows": 20000,
					"Actual Loops": 1,
					"Workers Planned": 2,
					"Workers Launched": 2,
					"Shared Hit Blocks": 221,
					"Shared Read Blocks": 0,
					"Temp Read Blocks": 47,
					"Temp Written Blocks": 56,
					Plans: [
						{
							"Node Type": "Sort",
							"Parent Relationship": "Outer",
							"Total Cost": 871.34,
							"Actual Total Time": 8.025,
							"Actual Loops": 3,
							"Sort Key": ["amount"],
							"Sort Method": "external merge",
							"Sort Space Used": 168,
							"Sort Space Type": "Disk",
							"Shared Hit Blocks": 221,
							"Shared Read Blocks": 0,
							"Temp Read Blocks": 47,
							"Temp Written Blocks": 56,
						},
					],
				},
			},
		]);

		expect(nodes[0]?.detail).toEqual([
			"Workers: 2 launched of 2 planned",
			"Buffers: shared hit=221 read=0 temp read=47 written=56",
		]);
		expect(nodes[0]?.children[0]?.detail).toEqual([
			"Sort Key: amount",
			"Sort Method: external merge (Disk: 168kB)",
			"Loops: 3",
			"Buffers: shared hit=221 read=0 temp read=47 written=56",
		]);
	});
});
