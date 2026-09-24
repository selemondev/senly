/**
 * Query-string coercion: HTTP query strings are always strings, so every
 * request-side numeric query param must coerce (`?limit=2` must validate).
 */
import { describe, expect, it } from "vitest";
import type * as z from "zod";

import { CheckoutSessionListRequestSchema } from "@/core/schemas/versions/2026-08-27/api";
import { customerListSchema } from "@/core/schemas/versions/2026-08-27/api/customer.schema";
import { EventListRequestSchema } from "@/core/schemas/versions/2026-08-27/api/event.schema";

const COERCED_QUERY_SCHEMAS: [string, z.ZodTypeAny][] = [
	["checkout sessions", CheckoutSessionListRequestSchema],
	["customers", customerListSchema],
	["events", EventListRequestSchema],
];

describe("query schemas accept string-encoded numbers (HTTP reality)", () => {
	it.each(COERCED_QUERY_SCHEMAS)(
		"%s: limit='2' parses to number 2",
		(_name, schema) => {
			const result = schema.safeParse({ limit: "2" });
			expect(result.success).toBe(true);
			if (result.success)
				expect((result.data as { limit: number }).limit).toBe(2);
		},
	);

	it.each(COERCED_QUERY_SCHEMAS)(
		"%s: still rejects out-of-range and non-numeric limits",
		(_name, schema) => {
			expect(schema.safeParse({ limit: "0" }).success).toBe(false);
			expect(schema.safeParse({ limit: "101" }).success).toBe(false);
			expect(schema.safeParse({ limit: "abc" }).success).toBe(false);
		},
	);
});
