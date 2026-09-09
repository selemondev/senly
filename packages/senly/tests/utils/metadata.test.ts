import { describe, expect, test } from "vitest";

import { metadataSchema } from "@/core/utils/metadata";

describe("metadataSchema", () => {
	test("preserves arbitrary JSON value types without coercing to strings", () => {
		const input = {
			tags: ["beta", "vip"],
			source: "website",
			customer_type: "premium",
			notes: "Preferred contact via email",
			preferences: {
				language: "en",
				marketing: true,
			},
			priority: 5,
			deleted_reason: null,
		};

		const parsed = metadataSchema.parse(input);

		// Types survive the round-trip — nothing is stringified.
		expect(parsed.tags).toEqual(["beta", "vip"]);
		expect(Array.isArray(parsed.tags)).toBe(true);
		expect(parsed.priority).toBe(5);
		expect(typeof parsed.priority).toBe("number");
		expect(parsed.preferences).toEqual({ language: "en", marketing: true });
		expect((parsed.preferences as { marketing: boolean }).marketing).toBe(true);
		expect(parsed.deleted_reason).toBeNull();
		expect(parsed).toEqual(input);
	});

	test("accepts each JSON primitive type as a value", () => {
		const input = {
			str: "hello",
			num: 42,
			negative: -3.14,
			bool_true: true,
			bool_false: false,
			empty: null,
			arr: [1, "two", false, null, { nested: "ok" }],
			obj: { a: { b: { c: [1, 2, 3] } } },
		};

		expect(metadataSchema.parse(input)).toEqual(input);
	});

	test("is backwards compatible with string-only metadata", () => {
		const legacy = { tags: "beta", source: "website" };
		expect(metadataSchema.parse(legacy)).toEqual(legacy);
	});

	test("rejects non-JSON values (e.g. functions, undefined)", () => {
		expect(metadataSchema.safeParse({ fn: () => 1 }).success).toBe(false);
		expect(metadataSchema.safeParse({ missing: undefined }).success).toBe(
			false,
		);
	});
});
