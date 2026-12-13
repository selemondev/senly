import { describe, expect, it } from "vitest";

import { keepNumberText, numberText } from "../src/lib/number-text";

describe("numberText", () => {
	it("keeps invalid input intact for field validation", () => {
		for (const value of [
			"-5",
			"1e2",
			"1.2.3",
			"1a2",
			"1,23",
			"KES 1,500.00",
			"1 2",
			"",
			"1.5",
		]) {
			expect(numberText(value)).toBe(value);
		}
	});

	it("normalizes complete thousands groups without dropping cents", () => {
		expect(numberText("1,500.00")).toBe("1500.00");
		expect(numberText("1,200,300")).toBe("1200300");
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
	it("leaves the caret beside an invalid character", () => {
		const input = box("1.2.3", 2);
		expect(keepNumberText(input)).toBe("1.2.3");
		expect(input.selectionStart).toBe(2);
	});

	it("keeps the caret beside the same digit after removing a group separator", () => {
		const input = box("1,234.50", 4);
		expect(keepNumberText(input)).toBe("1234.50");
		expect(input.selectionStart).toBe(3);
	});
});
