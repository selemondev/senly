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
 *
 * Every exit is a `StudioDatabaseError`. The caller's whole contract is that
 * `kind: "explain"` means a validated tree, which it upholds by downgrading
 * the statement to `kind: "rows"` when this module rejects — it can only do
 * that for the lane's own error type, so nothing foreign may escape.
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
	"CTE Name"?: string;
	"Join Type"?: string;
	/**
	 * How this node hangs off its parent — `Outer`, `Inner`, `InitPlan`,
	 * `SubPlan`, `Member`. Absent on the root, which has no parent.
	 */
	"Parent Relationship"?: string;
	/** `CTE big`, `InitPlan 1 (returns $0)`, `SubPlan 1`. */
	"Subplan Name"?: string;
	"Total Cost"?: number;
	"Plan Rows"?: number;
	"Actual Rows"?: number;
	"Actual Total Time"?: number;
	"Actual Loops"?: number;
	Filter?: string;
	"Index Cond"?: string;
	"Recheck Cond"?: string;
	"Hash Cond"?: string;
	"Merge Cond"?: string;
	"Join Filter"?: string;
	"Rows Removed by Filter"?: number;
	"Sort Key"?: string[];
	"Group Key"?: string[];
	"Sort Method"?: string;
	/** Kilobytes, with `Sort Space Type` naming `Memory` or `Disk`. */
	"Sort Space Used"?: number;
	"Sort Space Type"?: string;
	"Workers Planned"?: number;
	"Workers Launched"?: number;
	"Shared Hit Blocks"?: number;
	"Shared Read Blocks"?: number;
	"Local Hit Blocks"?: number;
	"Local Read Blocks"?: number;
	"Temp Read Blocks"?: number;
	"Temp Written Blocks"?: number;
	Plans?: ExplainPlan[];
};

const explainPlanSchema: z.ZodType<ExplainPlan> = z.lazy(() =>
	z.object({
		"Node Type": z.string(),
		"Relation Name": z.string().optional(),
		Alias: z.string().optional(),
		"Index Name": z.string().optional(),
		"CTE Name": z.string().optional(),
		"Join Type": z.string().optional(),
		"Parent Relationship": z.string().optional(),
		"Subplan Name": z.string().optional(),
		"Total Cost": z.number().optional(),
		"Plan Rows": z.number().optional(),
		"Actual Rows": z.number().optional(),
		"Actual Total Time": z.number().optional(),
		"Actual Loops": z.number().optional(),
		Filter: z.string().optional(),
		"Index Cond": z.string().optional(),
		"Recheck Cond": z.string().optional(),
		"Hash Cond": z.string().optional(),
		"Merge Cond": z.string().optional(),
		"Join Filter": z.string().optional(),
		"Rows Removed by Filter": z.number().optional(),
		"Sort Key": z.array(z.string()).optional(),
		"Group Key": z.array(z.string()).optional(),
		"Sort Method": z.string().optional(),
		"Sort Space Used": z.number().optional(),
		"Sort Space Type": z.string().optional(),
		"Workers Planned": z.number().optional(),
		"Workers Launched": z.number().optional(),
		"Shared Hit Blocks": z.number().optional(),
		"Shared Read Blocks": z.number().optional(),
		"Local Hit Blocks": z.number().optional(),
		"Local Read Blocks": z.number().optional(),
		"Temp Read Blocks": z.number().optional(),
		"Temp Written Blocks": z.number().optional(),
		Plans: z.array(explainPlanSchema).optional(),
	}),
);

/**
 * `EXPLAIN (FORMAT JSON)` answers an array with one entry per plan. The plan
 * itself stays `unknown` here: it is measured for depth before any recursive
 * decoder touches it.
 */
const explainPayloadSchema = z
	.array(
		z.object({
			Plan: z.unknown(),
			"Planning Time": z.number().optional(),
			"Execution Time": z.number().optional(),
		}),
	)
	.min(1);

/** One level of the walk: a node's children, without descending into them. */
const planChildrenSchema = z.object({
	Plans: z.array(z.unknown()).optional(),
});

/**
 * Deeper than any plan a server produces — postgres' own join collapse limits
 * keep real trees to tens of levels — and far below both the depth at which the
 * recursive decoder runs out of stack and the depth at which the tree view's
 * own recursion would.
 */
const EXPLAIN_MAX_DEPTH = 256;

const NOT_A_PLAN =
	"this EXPLAIN did not return a JSON plan; add `format json` to see it as a tree.";
const TOO_DEEP = `this EXPLAIN plan nests deeper than the console reads (${EXPLAIN_MAX_DEPTH} levels).`;

/** A plan the decoder itself could not finish: shape unknown, not shallow. */
const UNREADABLE =
	"this EXPLAIN plan could not be read; run the statement without `format json` to see the plan as text.";

/**
 * The payload was not a plan at all — text-format output, an empty array, a
 * future reshape. It carries no data beyond the base error, and exists only so
 * `run.ts` can tell it apart: this one downgrades the statement to the driver's
 * own rows, and every other parse failure — the depth refusal above all — has
 * to reach the reader as the error it is, not as a JSON blob in the grid.
 */
export class ExplainNotAPlanError extends StudioDatabaseError {
	constructor() {
		super("query_failed", NOT_A_PLAN);
	}
}

/**
 * Measure the plan breadth-first, iteratively, starting from an outline its
 * caller already decoded. Recursion is exactly what this guards against, so
 * the guard may not recurse itself.
 */
const withinDepthLimit = (outline: { Plans?: unknown[] }): boolean => {
	let level: unknown[] = outline.Plans ?? [];
	for (let depth = 1; level.length > 0; depth += 1) {
		if (depth >= EXPLAIN_MAX_DEPTH) return false;
		const next: unknown[] = [];
		for (const node of level) {
			const parsed = planChildrenSchema.safeParse(node);
			if (!parsed.success) continue;
			for (const child of parsed.data.Plans ?? []) next.push(child);
		}
		level = next;
	}
	return true;
};

/**
 * `Seq Scan on customers c`, `Index Scan using customers_pkey on customers`,
 * `CTE Scan on big b1`, and — for a branch postgres names — `CTE big —
 * Aggregate`, which is how psql itself introduces a subplan. Without the
 * prefix the branch renders anonymous, and a detail line that references
 * `(InitPlan 1).col1` points at a node the reader cannot find.
 */
const explainLabel = (plan: ExplainPlan): string => {
	const parts = [plan["Node Type"]];
	if (plan["Index Name"] !== undefined)
		parts.push(`using ${plan["Index Name"]}`);
	if (plan["Relation Name"] !== undefined)
		parts.push(`on ${plan["Relation Name"]}`);
	if (plan["CTE Name"] !== undefined) parts.push(`on ${plan["CTE Name"]}`);
	// The alias only earns a word when it is not the name already shown.
	if (
		plan.Alias !== undefined &&
		plan.Alias !== plan["Relation Name"] &&
		plan.Alias !== plan["CTE Name"]
	) {
		parts.push(plan.Alias);
	}
	const label = parts.join(" ");
	const subplan = plan["Subplan Name"];
	return subplan === undefined ? label : `${subplan} — ${label}`;
};

/** `quicksort (Memory: 49kB)`, `external merge (Disk: 168kB)`. */
const sortMethodLine = (plan: ExplainPlan): string | undefined => {
	const method = plan["Sort Method"];
	if (method === undefined) return undefined;
	const used = plan["Sort Space Used"];
	const space = plan["Sort Space Type"];
	if (used === undefined || space === undefined) return method;
	return `${method} (${space}: ${used}kB)`;
};

/**
 * `shared hit=109 read=0 temp read=47 written=56`. Shared blocks always show
 * when the plan was taken with BUFFERS; local and temp only when they moved,
 * because a spill is news and two more zeroes are not.
 */
const buffersLine = (plan: ExplainPlan): string | undefined => {
	const sharedHit = plan["Shared Hit Blocks"];
	const sharedRead = plan["Shared Read Blocks"];
	if (sharedHit === undefined && sharedRead === undefined) return undefined;

	let line = `Buffers: shared hit=${sharedHit ?? 0} read=${sharedRead ?? 0}`;
	const localHit = plan["Local Hit Blocks"] ?? 0;
	const localRead = plan["Local Read Blocks"] ?? 0;
	if (localHit > 0 || localRead > 0) {
		line += ` local hit=${localHit} read=${localRead}`;
	}
	const tempRead = plan["Temp Read Blocks"] ?? 0;
	const tempWritten = plan["Temp Written Blocks"] ?? 0;
	if (tempRead > 0 || tempWritten > 0) {
		line += ` temp read=${tempRead} written=${tempWritten}`;
	}
	return line;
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
	push("Merge Cond", plan["Merge Cond"]);
	push("Join Filter", plan["Join Filter"]);
	push("Filter", plan.Filter);
	push("Rows Removed by Filter", plan["Rows Removed by Filter"]);
	push("Sort Key", plan["Sort Key"]?.join(", "));
	push("Group Key", plan["Group Key"]?.join(", "));
	push("Sort Method", sortMethodLine(plan));

	// Launched matters more than planned: a plan that asked for four workers
	// and got none reads as a mystery without this line.
	const launched = plan["Workers Launched"];
	if (launched !== undefined) {
		lines.push(
			`Workers: ${launched} launched of ${plan["Workers Planned"] ?? launched} planned`,
		);
	}

	// Loops only matter when there is more than one; `actualMs` already carries
	// the multiplication, so this line is what lets a reader undo it.
	const loops = plan["Actual Loops"];
	if (loops !== undefined && loops > 1) lines.push(`Loops: ${loops}`);

	const buffers = buffersLine(plan);
	if (buffers !== undefined) lines.push(buffers);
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
		parentRelationship: plan["Parent Relationship"] ?? null,
		subplanName: plan["Subplan Name"] ?? null,
		detail: explainDetail(plan),
		children: (plan.Plans ?? []).map(toExplainNode),
	};
};

/** One `EXPLAIN` entry: its plan tree, plus the run's own timings. */
const explainEntryNode = (entry: {
	Plan?: unknown;
	"Planning Time"?: number;
	"Execution Time"?: number;
}): ExplainNode => {
	// Measured before the recursive decoder sees it: zod recurses per level
	// and a deep enough chain exhausts the stack inside `safeParse`, which
	// reports nothing — it throws.
	const outline = planChildrenSchema.safeParse(entry.Plan);
	if (!outline.success) throw new ExplainNotAPlanError();
	if (!withinDepthLimit(outline.data))
		throw new StudioDatabaseError("query_failed", TOO_DEEP);

	const plan = explainPlanSchema.safeParse(entry.Plan);
	if (!plan.success) throw new ExplainNotAPlanError();

	const node = toExplainNode(plan.data);
	// Whole-statement timings have no node of their own, and the root is where
	// a reader looks for them.
	if (entry["Planning Time"] !== undefined) {
		node.detail.push(`Planning Time: ${entry["Planning Time"]} ms`);
	}
	if (entry["Execution Time"] !== undefined) {
		node.detail.push(`Execution Time: ${entry["Execution Time"]} ms`);
	}
	return node;
};

/**
 * Turn `EXPLAIN (… FORMAT JSON)` output into the tree the UI renders.
 *
 * The payload is whatever the driver put in the plan column, so it is decoded
 * at this boundary rather than asserted. A payload that is not a plan — text
 * output, an empty array, a future reshape — rejects with
 * {@link ExplainNotAPlanError}; the caller catches that one and hands back the
 * driver's own rows instead, so `kind: "explain"` always means the cell holds
 * a validated node array. Every other rejection is the statement's error.
 */
export const parseExplainJson = (payload: unknown): ExplainNode[] => {
	try {
		const payloads = explainPayloadSchema.safeParse(payload);
		if (!payloads.success) throw new ExplainNotAPlanError();
		return payloads.data.map(explainEntryNode);
	} catch (cause) {
		if (cause instanceof StudioDatabaseError) throw cause;
		// Nothing foreign may leave: a decoder's own stack overflow must not
		// reach the wire. It leaves as a failure rather than as a downgrade,
		// because only a payload proven not to be a plan may be handed back as
		// rows — anything else would put a blob in the grid where the reader
		// needs a sentence.
		throw new StudioDatabaseError("query_failed", UNREADABLE);
	}
};
