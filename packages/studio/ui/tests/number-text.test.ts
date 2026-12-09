import { describe, expect, it } from "vitest";

import { keepNumberText, numberText } from "../src/lib/number-text";

describe("numberText", () => {
	it("drops letters wherever they land", () => {
		expect(numberText("1a2")).toBe("12");
		expect(numberText("abc")).toBe("");
	});

	it("keeps the first dot and drops the rest", () => {
		expect(numberText("1.2.3")).toBe("1.23");
		expect(numberText("..5")).toBe(".5");
	});

	it("reduces a pasted amount to its number", () => {
		expect(numberText("KES 1,500.00")).toBe("1500.00");
	});

	it("drops a minus sign", () => {
		expect(numberText("-5")).toBe("5");
	});

	it("leaves an empty box empty", () => {
		expect(numberText("")).toBe("");
	});

	it("keeps a decimal whole, so an integer box can refuse it", () => {
		expect(numberText("1.5")).toBe("1.5");
	});
});

const box = (value: string, caret: number): HTMLInputElement => {
	const input: Partial<HTMLInputElement> = {
		value,
		selectionStart: caret,
		setSelectionRange(start: number | null) {
			input.selectionStart = start;
		},
	};
	// SAFETY: keepNumberText only reads value/selectionStart and updates value/setSelectionRange.
	return input as HTMLInputElement;
};

describe("keepNumberText", () => {
	it("drops a second dot typed mid-value rather than the existing one", () => {
		const input = box("1.2.3", 2);
		expect(keepNumberText(input)).toBe("12.3");
		expect(input.selectionStart).toBe(1);
	});

	it("keeps the caret in place when a letter is dropped", () => {
		const input = box("1a2.3", 2);
		expect(keepNumberText(input)).toBe("12.3");
		expect(input.selectionStart).toBe(1);
	});
});
