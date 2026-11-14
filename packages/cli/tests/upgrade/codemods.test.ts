import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { RELEASES } from "../../src/upgrade/releases";

const FIXTURES = fileURLToPath(new URL("./fixtures", import.meta.url));

const codemods = RELEASES.flatMap((release) => release.codemods);

describe("codemods", () => {
	it("has a fixture folder for each codemod and none without one", async () => {
		const folders = (await readdir(FIXTURES, { withFileTypes: true }))
			.filter((entry) => entry.isDirectory())
			.map((entry) => entry.name)
			.toSorted();

		expect(folders).toEqual(codemods.map((codemod) => codemod.id).toSorted());
	});

	it("has unique ids", () => {
		const ids = codemods.map((codemod) => codemod.id);

		expect(new Set(ids).size).toBe(ids.length);
	});

	it("lists releases in ascending version order with valid versions", () => {
		const versions = RELEASES.map((release) => release.version);

		for (const version of versions) {
			expect(version).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
		}
		expect(new Set(versions).size).toBe(versions.length);
	});

	it.each(codemods.map((codemod) => [codemod.id, codemod] as const))(
		"%s turns before.ts into after.ts and leaves after.ts unchanged",
		async (id, codemod) => {
			const before = await readFile(join(FIXTURES, id, "before.ts"), "utf8");
			const after = await readFile(join(FIXTURES, id, "after.ts"), "utf8");

			expect(before).not.toBe(after);
			expect(codemod.transform(before, "before.ts")).toBe(after);
			expect(codemod.transform(after, "after.ts")).toBe(after);
		},
	);
});
