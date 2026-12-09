import * as z from "zod";

export type JsonValue =
	| string
	| number
	| boolean
	| null
	| JsonValue[]
	| { [key: string]: JsonValue };

export const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
	z.union([
		z.string(),
		z.number(),
		z.boolean(),
		z.null(),
		z.array(jsonValueSchema),
		z.record(z.string(), jsonValueSchema),
	]),
);

export const MAX_METADATA_DEPTH = 20;

export const MAX_METADATA_NODES = 10_000;

// STRUCTURAL: guards arbitrary pre-parse metadata input against depth and node-count DoS before Zod recursion.
const exceedsMetadataLimits = (root: unknown): "depth" | "size" | undefined => {
	let level: unknown[] = [root];
	let nodes = 1;
	for (let depth = 0; level.length > 0; depth += 1) {
		const next: unknown[] = [];
		for (const value of level) {
			if (!(value instanceof Object) || value instanceof Function) continue;
			if (depth >= MAX_METADATA_DEPTH) return "depth";
			for (const child of Array.isArray(value) ? value : Object.values(value)) {
				nodes += 1;
				if (nodes > MAX_METADATA_NODES) return "size";
				next.push(child);
			}
		}
		level = next;
	}
	return undefined;
};

export const metadataSchema = z.preprocess(
	(value, context) => {
		const exceeded = exceedsMetadataLimits(value);
		if (exceeded) {
			context.issues.push({
				code: "custom",
				input: value,
				message:
					exceeded === "depth"
						? `Metadata can be nested at most ${MAX_METADATA_DEPTH} levels deep`
						: `Metadata can hold at most ${MAX_METADATA_NODES} values`,
			});
		}
		return value;
	},
	z.record(z.string(), jsonValueSchema),
);

export type Metadata = Record<string, JsonValue>;
