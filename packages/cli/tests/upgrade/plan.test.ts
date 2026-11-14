import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
	findSourceFiles,
	planUpgrade,
	writeChanges,
} from "../../src/upgrade/plan";
import {
	type Codemod,
	type Release,
	releasesBetween,
} from "../../src/upgrade/releases";

const rename: Codemod = {
	id: "rename-price-id",
	summary: "Rename priceId to price",
	transform: (source) => source.replaceAll("priceId:", "price:"),
};

const release = (version: string, codemods: Codemod[] = []): Release => ({
	version,
	codemods,
});

const dirs: string[] = [];

const project = async (files: Record<string, string>): Promise<string> => {
	const dir = await mkdtemp(join(tmpdir(), "senly-upgrade-"));
	dirs.push(dir);
	for (const [path, content] of Object.entries(files)) {
		await mkdir(join(dir, path, ".."), { recursive: true });
		await writeFile(join(dir, path), content);
	}
	return dir;
};

afterEach(async () => {
	for (const dir of dirs.splice(0))
		await rm(dir, { recursive: true, force: true });
});

describe("releasesBetween", () => {
	const all = [release("3.0.0"), release("1.1.0"), release("2.0.0")];

	it("keeps releases above the installed version up to the target, oldest first", () => {
		expect(
			releasesBetween(all, "1.0.0", "2.0.0").map((r) => r.version),
		).toEqual(["1.1.0", "2.0.0"]);
	});

	it("excludes the installed version itself and anything past the target", () => {
		expect(releasesBetween(all, "1.1.0", "1.9.9")).toEqual([]);
	});

	it("returns nothing for an empty or reversed range", () => {
		expect(releasesBetween(all, "2.0.0", "2.0.0")).toEqual([]);
		expect(releasesBetween(all, "3.0.0", "1.0.0")).toEqual([]);
	});
});

describe("findSourceFiles", () => {
	it("lists source files and skips node_modules, build output and dot folders", async () => {
		const dir = await project({
			"src/app.ts": "",
			"src/view.tsx": "",
			"senly.config.mjs": "",
			"README.md": "",
			"node_modules/pkg/index.js": "",
			"dist/app.js": "",
			".next/server.js": "",
		});

		const found = await findSourceFiles(dir);

		expect(found.map((path) => path.slice(dir.length + 1))).toEqual([
			"senly.config.mjs",
			"src/app.ts",
			"src/view.tsx",
		]);
	});
});

describe("planUpgrade", () => {
	it("changes only files that import Senly and names the codemods that did", async () => {
		const dir = await project({
			"a.ts": `import "@senly/core";\nconst x = { priceId: 1 };\n`,
			"b.ts": `const y = { priceId: 1 };\n`,
			"c.ts": `import "@senly/core";\nconst z = 1;\n`,
		});

		const changes = await planUpgrade(dir, await findSourceFiles(dir), [
			release("2.0.0", [rename]),
		]);

		expect(changes).toEqual([
			{
				path: join(dir, "a.ts"),
				file: "a.ts",
				before: `import "@senly/core";\nconst x = { priceId: 1 };\n`,
				after: `import "@senly/core";\nconst x = { price: 1 };\n`,
				codemods: ["rename-price-id"],
			},
		]);
	});

	it("runs codemods in release order on the output of the one before", async () => {
		const dir = await project({ "a.ts": `import "@senly/core"; a\n` });
		const first: Codemod = {
			id: "first",
			summary: "a to b",
			transform: (source) => source.replace(" a\n", " b\n"),
		};
		const second: Codemod = {
			id: "second",
			summary: "b to c",
			transform: (source) => source.replace(" b\n", " c\n"),
		};

		const [change] = await planUpgrade(dir, await findSourceFiles(dir), [
			release("1.1.0", [first]),
			release("1.2.0", [second]),
		]);

		expect(change?.after).toBe(`import "@senly/core"; c\n`);
		expect(change?.codemods).toEqual(["first", "second"]);
	});
});

describe("writeChanges", () => {
	it("replaces the file, keeps its permissions and leaves no temporary file", async () => {
		const dir = await project({ "a.ts": "old" });
		const path = join(dir, "a.ts");
		const { mode } = await stat(path);

		await writeChanges([
			{ path, file: "a.ts", before: "old", after: "new", codemods: [] },
		]);

		expect(await readFile(path, "utf8")).toBe("new");
		expect((await stat(path)).mode).toBe(mode);
		expect(await readdir(dir)).toEqual(["a.ts"]);
	});

	it("writes nothing when a later file can't be staged", async () => {
		const dir = await project({ "a.ts": "old" });
		const path = join(dir, "a.ts");

		await expect(
			writeChanges([
				{ path, file: "a.ts", before: "old", after: "new", codemods: [] },
				{
					path: join(dir, "gone.ts"),
					file: "gone.ts",
					before: "",
					after: "x",
					codemods: [],
				},
			]),
		).rejects.toThrow();

		expect(await readFile(path, "utf8")).toBe("old");
		expect(await readdir(dir)).toEqual(["a.ts"]);
	});
});
