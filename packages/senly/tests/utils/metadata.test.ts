import { describe, expect, test } from "vitest";

import { MAX_METADATA_NODES, metadataSchema } from "@/core/utils/metadata";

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

		expect(parsed.tags).toEqual(["beta", "vip"]);
		expect(Array.isArray(parsed.tags)).toBe(true);
		expect(parsed.priority).toBe(5);
		expect(Object.prototype.toString.call(parsed.priority)).toBe(
			"[object Number]",
		);
		expect(parsed.preferences).toEqual({ language: "en", marketing: true });
		// SAFETY: the assertion immediately above verified parsed.preferences equals `{ language: "en", marketing: true }`.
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

	test("rejects NUL characters in keys, values, nested objects, and arrays", () => {
		expect(metadataSchema.safeParse({ note: "abc\0def" }).success).toBe(false);
		expect(metadataSchema.safeParse({ "bad\0key": "ok" }).success).toBe(false);
		expect(
			metadataSchema.safeParse({ nested: { deep: ["ok", "a\0b"] } }).success,
		).toBe(false);
	});
});

describe("metadataSchema size limit", () => {
	test("rejects a very wide array without throwing", () => {
		const result = metadataSchema.safeParse({
			list: Array.from({ length: 500_000 }, () => 1),
		});
		expect(result.success).toBe(false);
	});

	test("rejects a very wide object without throwing", () => {
		const wide: Record<string, number> = {};
		for (let i = 0; i < 500_000; i += 1) wide[`k${i}`] = i;
		const result = metadataSchema.safeParse({ wide });
		expect(result.success).toBe(false);
	});

	test("accepts metadata at the limit and ordinary metadata", () => {
		expect(
			metadataSchema.safeParse({
				list: Array.from({ length: MAX_METADATA_NODES - 2 }, () => 1),
			}).success,
		).toBe(true);
		expect(metadataSchema.safeParse({ a: "b", c: { d: [1, 2] } }).success).toBe(
			true,
		);
	});
});
