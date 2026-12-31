import { describe, expect, it } from "vitest";

import { SENLY_BASE_ERROR_CODES } from "../src/base-error-codes.js";

describe("base error codes", () => {
	it("gives every listed code its own name and a message", () => {
		for (const [key, value] of Object.entries(SENLY_BASE_ERROR_CODES)) {
			expect(value.code).toBe(key);
			expect(value.message.length).toBeGreaterThan(0);
		}
	});
});
