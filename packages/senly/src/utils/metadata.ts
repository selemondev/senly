/**
 * Metadata is a true JSON object; persistence, webhooks and API responses preserve
 * value types verbatim.
 */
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

/** A metadata bag: string keys mapped to arbitrary JSON values. */
export const metadataSchema = z.record(z.string(), jsonValueSchema);

export type Metadata = Record<string, JsonValue>;
