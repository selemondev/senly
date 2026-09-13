/**
 * Postgres' `EXPLAIN (… FORMAT JSON)` output, normalized into the tree the
 * console renders.
 *
 * The key names are postgres' own, read from data-peek's adapter
 * (apps/desktop/src/main/adapters/postgres-adapter.ts:853-864, MIT, Copyright
 * (c) 2024 Rohith Gilla), which runs `EXPLAIN (ANALYZE, COSTS, VERBOSE,
 * BUFFERS, FORMAT JSON)` and reads `rows[0]['QUERY PLAN']`. This lane never
 * rewrites the user's SQL: the payload is simply whatever the driver put in
 * that first cell — parsed json for a `json`-typed column, a plain string for
 * text output, anything at all from a future postgres. That makes it an I/O
 * boundary, so it is decoded with zod rather than asserted.
 */
import * as z from "zod";

import type { ExplainNode } from "./contract";
import { StudioDatabaseError } from "./errors";

/**
 * A postgres plan node as `FORMAT JSON` writes it. Only the keys the tree shows
 * are declared; zod drops the rest, which is what keeps a postgres upgrade that
 * adds a key from breaking the console.
 */
type ExplainPlan = {
	"Node Type": string;
	"Relation Name"?: string;
	Alias?: string;
	"Index Name"?: string;
	"Join Type"?: string;
	"Total Cost"?: number;
	"Plan Rows"?: number;
	"Actual Rows"?: number;
	"Actual Total Time"?: number;
	"Actual Loops"?: number;
	Filter?: string;
	"Index Cond"?: string;
	"Recheck Cond"?: string;
	"Hash Cond"?: string;
	"Join Filter"?: string;
	"Rows Removed by Filter"?: number;
	"Sort Key"?: string[];
	"Group Key"?: string[];
	"Shared Hit Blocks"?: number;
	"Shared Read Blocks"?: number;
	Plans?: ExplainPlan[];
};

const explainPlanSchema: z.ZodType<ExplainPlan> = z.lazy(() =>
	z.object({
		"Node Type": z.string(),
		"Relation Name": z.string().optional(),
		Alias: z.string().optional(),
		"Index Name": z.string().optional(),
		"Join Type": z.string().optional(),
		"Total Cost": z.number().optional(),
		"Plan Rows": z.number().optional(),
		"Actual Rows": z.number().optional(),
		"Actual Total Time": z.number().optional(),
		"Actual Loops": z.number().optional(),
		Filter: z.string().optional(),
		"Index Cond": z.string().optional(),
		"Recheck Cond": z.string().optional(),
		"Hash Cond": z.string().optional(),
		"Join Filter": z.string().optional(),
		"Rows Removed by Filter": z.number().optional(),
		"Sort Key": z.array(z.string()).optional(),
		"Group Key": z.array(z.string()).optional(),
		"Shared Hit Blocks": z.number().optional(),
		"Shared Read Blocks": z.number().optional(),
		Plans: z.array(explainPlanSchema).optional(),
	}),
);

/** `EXPLAIN (FORMAT JSON)` answers an array with one entry per plan. */
const explainPayloadSchema = z
	.array(
		z.object({
			Plan: explainPlanSchema,
			"Planning Time": z.number().optional(),
			"Execution Time": z.number().optional(),
		}),
	)
	.min(1);

/** `Seq Scan on customers c`, `Index Scan using customers_pkey on customers`. */
const explainLabel = (plan: ExplainPlan): string => {
	const parts = [plan["Node Type"]];
	if (plan["Index Name"] !== undefined)
		parts.push(`using ${plan["Index Name"]}`);
	if (plan["Relation Name"] !== undefined)
		parts.push(`on ${plan["Relation Name"]}`);
	// The alias only earns a word when it is not the table's own name.
	if (plan.Alias !== undefined && plan.Alias !== plan["Relation Name"]) {
		parts.push(plan.Alias);
	}
	return parts.join(" ");
};

const explainDetail = (plan: ExplainPlan): string[] => {
	const lines: string[] = [];
	const push = (label: string, value: string | number | undefined): void => {
		if (value !== undefined) lines.push(`${label}: ${value}`);
	};

	push("Join Type", plan["Join Type"]);
	push("Index Cond", plan["Index Cond"]);
	push("Recheck Cond", plan["Recheck Cond"]);
	push("Hash Cond", plan["Hash Cond"]);
	push("Join Filter", plan["Join Filter"]);
	push("Filter", plan.Filter);
	push("Rows Removed by Filter", plan["Rows Removed by Filter"]);
	push("Sort Key", plan["Sort Key"]?.join(", "));
	push("Group Key", plan["Group Key"]?.join(", "));
	// Loops only matter when there is more than one; `actualMs` already carries
	// the multiplication, so this line is what lets a reader undo it.
	const loops = plan["Actual Loops"];
	if (loops !== undefined && loops > 1) lines.push(`Loops: ${loops}`);

	const hit = plan["Shared Hit Blocks"];
	const read = plan["Shared Read Blocks"];
	if (hit !== undefined || read !== undefined) {
		lines.push(`Buffers: shared hit=${hit ?? 0} read=${read ?? 0}`);
	}
	return lines;
};

const toExplainNode = (plan: ExplainPlan): ExplainNode => {
	const perLoop = plan["Actual Total Time"];
	return {
		label: explainLabel(plan),
		costTotal: plan["Total Cost"] ?? null,
		rowsPlanned: plan["Plan Rows"] ?? null,
		rowsActual: plan["Actual Rows"] ?? null,
		// Inclusive wall time: postgres reports per-loop time, and a node inside
		// a nested loop ran once per loop.
		actualMs:
			perLoop === undefined ? null : perLoop * (plan["Actual Loops"] ?? 1),
		detail: explainDetail(plan),
		children: (plan.Plans ?? []).map(toExplainNode),
	};
};

/**
 * Turn `EXPLAIN (… FORMAT JSON)` output into the tree the UI renders.
 *
 * The payload is whatever the driver put in the plan column, so it is decoded
 * at this boundary rather than asserted. A payload that is not a plan — text
 * output, an empty array, a future reshape — rejects; the caller catches that
 * and hands back the driver's own rows instead, so `kind: "explain"` always
 * means the cell holds a validated node array.
 */
export const parseExplainJson = (payload: unknown): ExplainNode[] => {
	const parsed = explainPayloadSchema.safeParse(payload);
	if (!parsed.success) {
		throw new StudioDatabaseError(
			"query_failed",
			"this EXPLAIN did not return a JSON plan; add `format json` to see it as a tree.",
		);
	}
	return parsed.data.map((entry) => {
		const node = toExplainNode(entry.Plan);
		// Whole-statement timings have no node of their own, and the root is
		// where a reader looks for them.
		if (entry["Planning Time"] !== undefined) {
			node.detail.push(`Planning Time: ${entry["Planning Time"]} ms`);
		}
		if (entry["Execution Time"] !== undefined) {
			node.detail.push(`Execution Time: ${entry["Execution Time"]} ms`);
		}
		return node;
	});
};
