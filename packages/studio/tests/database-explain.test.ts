/**
 * Normalizing postgres' `FORMAT JSON` plans into the tree the console renders.
 *
 * The fixtures are postgres' own key names — `Node Type`, `Actual Total Time`,
 * `Shared Hit Blocks` — because that spelling is the whole correctness of this
 * parser. The payload arrives as `unknown` off a driver, so the cases that
 * matter most are the ones that are not a plan at all.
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
			const error = (() => {
				try {
					parseExplainJson(payload);
				} catch (cause) {
					if (cause instanceof StudioDatabaseError) return cause;
					throw cause;
				}
				throw new Error(`expected a rejection for ${JSON.stringify(payload)}`);
			})();
			expect(error.code).toBe("query_failed");
		}
	});
});
