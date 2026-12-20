import { describe, expect, it } from "vitest";

import { valueAt } from "../src/json";

describe("valueAt", () => {
	it("resolves nested own properties", () => {
		expect(valueAt({ a: { b: 42 } }, "a.b")).toBe(42);
		expect(valueAt({ a: { b: 42 } }, "a.missing")).toBeUndefined();
	});

	it("does not read properties from the object prototype chain", () => {
		const payload = { a: { b: 1 } };
		expect(valueAt(payload, "constructor")).toBeUndefined();
		expect(valueAt(payload, "toString")).toBeUndefined();
		expect(valueAt(payload, "__proto__")).toBeUndefined();
		expect(valueAt(payload, "a.valueOf")).toBeUndefined();
	});
});
