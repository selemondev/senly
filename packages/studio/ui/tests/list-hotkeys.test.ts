import { describe, expect, it } from "vitest";

import { stepRow } from "../src/routes/use-list-hotkeys";

describe("stepRow", () => {
	it("moves one row down and up from the focused row", () => {
		expect(stepRow(2, 5, 1)).toBe(3);
		expect(stepRow(2, 5, -1)).toBe(1);
	});

	it("stops at the last row instead of wrapping to the first", () => {
		expect(stepRow(4, 5, 1)).toBe(4);
	});

	it("stops at the first row instead of wrapping to the last", () => {
		expect(stepRow(0, 5, -1)).toBe(0);
	});

	it("enters the list at the edge the step points to when no row has focus", () => {
		expect(stepRow(-1, 5, 1)).toBe(0);
		expect(stepRow(-1, 5, -1)).toBe(4);
	});

	it("has nowhere to go on an empty page", () => {
		expect(stepRow(-1, 0, 1)).toBeNull();
		expect(stepRow(0, 0, -1)).toBeNull();
	});
});
