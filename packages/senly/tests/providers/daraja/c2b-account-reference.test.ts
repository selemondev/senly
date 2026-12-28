import { describe, expect, test } from "vitest";

import {
	generateAccountReference,
	normalizeAccountReference,
} from "@/core/customer-balance/account-reference";
const REFERENCE = "ACC-7KQ4M2XD";

describe("account reference", () => {
	test("generates a 12-character reference that normalizes to itself", () => {
		const reference = generateAccountReference();

		expect(reference).toMatch(/^ACC-[A-HJ-NP-Z2-9]{8}$/);
		expect(normalizeAccountReference(reference)).toBe(reference);
	});

	test("generates a different reference each time", () => {
		const references = new Set(
			Array.from({ length: 1_000 }, generateAccountReference),
		);

		expect(references.size).toBe(1_000);
	});

	test("reads a reference typed in lower case with spaces around it", () => {
		expect(normalizeAccountReference(" acc-7kq4m2xd ")).toBe(REFERENCE);
	});

	test.each(["", "INV-000101", "ACC-7KQ4M2X", "ACC-7KQ4M2XD9", "ACC-0KQ4M2XD"])(
		"does not read %j as a reference",
		(typed) => {
			expect(normalizeAccountReference(typed)).toBeNull();
		},
	);
});
