import { describe, expect, it } from "vitest";

import { readPersistedFlag } from "../src/lib/persisted-flag";

const storage = (value: string | null) => ({ getItem: () => value });

describe("readPersistedFlag", () => {
	it("reads the two stored spellings and falls back on anything else", () => {
		expect(readPersistedFlag(storage("true"), "k", false)).toBe(true);
		expect(readPersistedFlag(storage("false"), "k", true)).toBe(false);
		expect(readPersistedFlag(storage(null), "k", true)).toBe(true);
		expect(readPersistedFlag(storage("yes"), "k", false)).toBe(false);
	});
});
