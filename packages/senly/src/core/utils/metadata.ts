/**
 * Shared metadata schema.
 *
 * Metadata is a true JSON object: values may be any valid JSON type — string,
 * number, boolean, null, nested object, or array. This replaces the previous
 * string-only / string-or-number records that coerced everything to strings and
 * lost type information across serialization. Persistence (Postgres `jsonb`),
 * webhook payloads, and API responses all preserve these types verbatim.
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

/**
 * A metadata bag: string keys mapped to arbitrary JSON values.
 *
 * Backwards compatible with the old string-only metadata — every previously
 * valid `Record<string, string>` is still a valid `Metadata` — while also
 * accepting numbers, booleans, null, arrays, and nested objects.
 */
export const metadataSchema = z.record(z.string(), jsonValueSchema);

export type Metadata = Record<string, JsonValue>;
