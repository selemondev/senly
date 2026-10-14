import * as z from "zod";

import type { ExplainNode } from "./contract";
import { StudioDatabaseError } from "./errors";

type ExplainPlan = {
	"Node Type": string;
	"Relation Name"?: string;
	Alias?: string;
	"Index Name"?: string;
	"CTE Name"?: string;
	"Join Type"?: string;
	"Parent Relationship"?: string;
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

const explainPayloadSchema = z
	.array(
		z.object({
			Plan: z.unknown(),
			"Planning Time": z.number().optional(),
			"Execution Time": z.number().optional(),
		}),
	)
	.min(1);

const planChildrenSchema = z.object({
	Plans: z.array(z.unknown()).optional(),
});

const EXPLAIN_MAX_DEPTH = 256;

const NOT_A_PLAN =
	"this EXPLAIN did not return a JSON plan; add `format json` to see it as a tree.";
const TOO_DEEP = `this EXPLAIN plan nests deeper than the console reads (${EXPLAIN_MAX_DEPTH} levels).`;

const UNREADABLE =
	"this EXPLAIN plan could not be read; run the statement without `format json` to see the plan as text.";

export class ExplainNotAPlanError extends StudioDatabaseError {
	constructor() {
		super("query_failed", NOT_A_PLAN);
	}
}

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

const explainLabel = (plan: ExplainPlan): string => {
	const parts = [plan["Node Type"]];
	if (plan["Index Name"] !== undefined)
		parts.push(`using ${plan["Index Name"]}`);
	if (plan["Relation Name"] !== undefined)
		parts.push(`on ${plan["Relation Name"]}`);
	if (plan["CTE Name"] !== undefined) parts.push(`on ${plan["CTE Name"]}`);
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

const sortMethodLine = (plan: ExplainPlan): string | undefined => {
	const method = plan["Sort Method"];
	if (method === undefined) return undefined;
	const used = plan["Sort Space Used"];
	const space = plan["Sort Space Type"];
	if (used === undefined || space === undefined) return method;
	return `${method} (${space}: ${used}kB)`;
};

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

	const launched = plan["Workers Launched"];
	if (launched !== undefined) {
		lines.push(
			`Workers: ${launched} launched of ${plan["Workers Planned"] ?? launched} planned`,
		);
	}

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
		actualMs:
			perLoop === undefined ? null : perLoop * (plan["Actual Loops"] ?? 1),
		parentRelationship: plan["Parent Relationship"] ?? null,
		subplanName: plan["Subplan Name"] ?? null,
		detail: explainDetail(plan),
		children: (plan.Plans ?? []).map(toExplainNode),
	};
};

const explainEntryNode = (entry: {
	Plan?: unknown;
	"Planning Time"?: number;
	"Execution Time"?: number;
}): ExplainNode => {
	const outline = planChildrenSchema.safeParse(entry.Plan);
	if (!outline.success) throw new ExplainNotAPlanError();
	if (!withinDepthLimit(outline.data))
		throw new StudioDatabaseError("query_failed", TOO_DEEP);

	const plan = explainPlanSchema.safeParse(entry.Plan);
	if (!plan.success) throw new ExplainNotAPlanError();

	const node = toExplainNode(plan.data);
	if (entry["Planning Time"] !== undefined) {
		node.detail.push(`Planning Time: ${entry["Planning Time"]} ms`);
	}
	if (entry["Execution Time"] !== undefined) {
		node.detail.push(`Execution Time: ${entry["Execution Time"]} ms`);
	}
	return node;
};

export const parseExplainJson = (payload: unknown): ExplainNode[] => {
	try {
		const payloads = explainPayloadSchema.safeParse(payload);
		if (!payloads.success) throw new ExplainNotAPlanError();
		return payloads.data.map(explainEntryNode);
	} catch (cause) {
		if (cause instanceof StudioDatabaseError) throw cause;
		throw new StudioDatabaseError("query_failed", UNREADABLE);
	}
};
