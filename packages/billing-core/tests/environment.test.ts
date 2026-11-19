import { describe, expect, it } from "vitest";

import { readEnvironment } from "../src/environment";

describe("readEnvironment", () => {
	it("is handheld when the page has no hover and a coarse pointer", () => {
		const matchMedia = (query: string) => ({
			matches: query === "(hover: none) and (pointer: coarse)",
		});
		expect(readEnvironment(matchMedia)).toEqual({ handheld: true });
	});

	it("is not handheld when the query does not match", () => {
		expect(readEnvironment(() => ({ matches: false }))).toEqual({
			handheld: false,
		});
	});

	it("is not handheld without matchMedia", () => {
		expect(readEnvironment()).toEqual({ handheld: false });
	});
});
