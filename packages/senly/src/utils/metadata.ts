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

const isString = (value: unknown): value is string =>
	Object.prototype.toString.call(value) === "[object String]";

// STRUCTURAL: guards arbitrary pre-parse metadata input against depth, node-count DoS, and PostgreSQL-rejected NUL characters before Zod recursion.
const exceedsMetadataLimits = (
	root: unknown,
): "depth" | "size" | "nul" | undefined => {
	let level: unknown[] = [root];
	let nodes = 1;
	for (let depth = 0; level.length > 0; depth += 1) {
		const next: unknown[] = [];
		for (const value of level) {
			if (isString(value)) {
				if (value.includes("\0")) return "nul";
				continue;
			}
			if (!(value instanceof Object) || value instanceof Function) continue;
			if (depth >= MAX_METADATA_DEPTH) return "depth";
			if (Array.isArray(value)) {
				for (const child of value) {
					nodes += 1;
					if (nodes > MAX_METADATA_NODES) return "size";
					next.push(child);
				}
			} else {
				for (const [key, child] of Object.entries(value)) {
					if (key.includes("\0")) return "nul";
					nodes += 1;
					if (nodes > MAX_METADATA_NODES) return "size";
					next.push(child);
				}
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
						: exceeded === "nul"
							? "Metadata keys and strings cannot contain NUL characters"
							: `Metadata can hold at most ${MAX_METADATA_NODES} values`,
			});
		}
		return value;
	},
	z.record(z.string(), jsonValueSchema),
);

export type Metadata = Record<string, JsonValue>;
