// Metadata is a real JSON object, so persistence, webhooks and responses keep value types verbatim.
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

export const metadataSchema = z.record(z.string(), jsonValueSchema);

export type Metadata = Record<string, JsonValue>;
