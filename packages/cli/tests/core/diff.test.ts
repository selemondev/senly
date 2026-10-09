import { describe, expect, it } from "vitest";

import { renderFileDiff } from "../../src/core/diff";

describe("renderFileDiff", () => {
	it("shows every line of a new file as added", () => {
		expect(renderFileDiff(null, "a\nb\n", ".env")).toBe(
			".env (new file)\n+ a\n+ b",
		);
	});

	it("says so when nothing changes", () => {
		expect(renderFileDiff("a\n", "a\n", "x.ts")).toBe("x.ts (no changes)");
	});

	it("marks removed and added lines around shared ones", () => {
		expect(renderFileDiff("a\nb\nc\n", "a\nB\nc\n", "x.ts")).toBe(
			"x.ts\n  a\n- b\n+ B\n  c",
		);
	});

	it("keeps three lines of context and elides the rest", () => {
		const before = Array.from({ length: 20 }, (_, i) => `line ${i}`);
		const after = [...before];
		after[2] = "changed 2";
		after[17] = "changed 17";
		const rendered = renderFileDiff(
			`${before.join("\n")}\n`,
			`${after.join("\n")}\n`,
			"x.ts",
		);
		expect(rendered.split("\n")).toEqual([
			"x.ts",
			"  line 0",
			"  line 1",
			"- line 2",
			"+ changed 2",
			"  line 3",
			"  line 4",
			"  line 5",
			"  ⋮",
			"  line 14",
			"  line 15",
			"  line 16",
			"- line 17",
			"+ changed 17",
			"  line 18",
			"  line 19",
		]);
	});

	it("colours added and removed lines when asked", () => {
		expect(renderFileDiff("a\n", "b\n", "x.ts", { color: true })).toBe(
			"\u001b[1mx.ts\u001b[22m\n\u001b[31m- a\u001b[39m\n\u001b[32m+ b\u001b[39m",
		);
	});
});
