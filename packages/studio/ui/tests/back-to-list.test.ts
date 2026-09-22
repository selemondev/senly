import { describe, expect, it } from "vitest";

import { shouldGoBackToList } from "../src/routes/customers/back-to-list";
import type { BackToListClick } from "../src/routes/customers/back-to-list";

const PLAIN: BackToListClick = {
	defaultPrevented: false,
	button: 0,
	metaKey: false,
	ctrlKey: false,
	shiftKey: false,
	altKey: false,
};

describe("shouldGoBackToList", () => {
	it("walks history back on a plain primary click from the list", () => {
		expect(shouldGoBackToList(PLAIN, "list", true)).toBe(true);
	});

	it.each([
		["meta", { metaKey: true }],
		["ctrl", { ctrlKey: true }],
		["shift", { shiftKey: true }],
		["alt", { altKey: true }],
	])("lets a %s-modified click follow the link", (_, patch) => {
		expect(shouldGoBackToList({ ...PLAIN, ...patch }, "list", true)).toBe(
			false,
		);
	});

	it("lets a non-primary click follow the link", () => {
		expect(shouldGoBackToList({ ...PLAIN, button: 1 }, "list", true)).toBe(
			false,
		);
	});

	it("leaves a click another handler already claimed alone", () => {
		expect(
			shouldGoBackToList({ ...PLAIN, defaultPrevented: true }, "list", true),
		).toBe(false);
	});

	it("follows the link when the detail was not opened from the list", () => {
		expect(shouldGoBackToList(PLAIN, undefined, true)).toBe(false);
	});

	it("follows the link when there is no history entry to go back to", () => {
		expect(shouldGoBackToList(PLAIN, "list", false)).toBe(false);
	});
});
