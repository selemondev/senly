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

const exceedsMetadataDepth = (root: unknown): boolean => {
	let level: unknown[] = [root];
	for (let depth = 0; level.length > 0; depth += 1) {
		const next: unknown[] = [];
		for (const value of level) {
			if (value === null || typeof value !== "object") continue;
			if (depth >= MAX_METADATA_DEPTH) return true;
			next.push(...(Array.isArray(value) ? value : Object.values(value)));
		}
		level = next;
	}
	return false;
};

export const metadataSchema = z.preprocess(
	(value, context) => {
		if (exceedsMetadataDepth(value)) {
			context.issues.push({
				code: "custom",
				input: value,
				message: `Metadata can be nested at most ${MAX_METADATA_DEPTH} levels deep`,
			});
		}
		return value;
	},
	z.record(z.string(), jsonValueSchema),
);

export type Metadata = Record<string, JsonValue>;
