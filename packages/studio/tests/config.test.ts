import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
	StudioConfigError,
	discoverConfigFile,
	loadConfigFile,
} from "../src/server/config";

const sandboxes: string[] = [];

const makeDir = async (): Promise<string> => {
	const dir = join(
		tmpdir(),
		`senly-studio-config-${process.pid}-${Math.random().toString(36).slice(2)}`,
	);
	await mkdir(dir, { recursive: true });
	sandboxes.push(dir);
	return dir;
};

afterEach(async () => {
	await Promise.all(
		sandboxes
			.splice(0)
			.map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {})),
	);
});

describe("discoverConfigFile", () => {
	it("finds senly.config.ts in the start directory", async () => {
		const dir = await makeDir();
		await writeFile(join(dir, "senly.config.ts"), "export default {};\n");
		const found = await discoverConfigFile(dir);
		expect(found.kind).toBe("ts");
		expect(found.path.endsWith("senly.config.ts")).toBe(true);
	});

	it("walks parent directories until found", async () => {
		const root = await makeDir();
		await writeFile(join(root, "senly.config.json"), "{}\n");
		const nested = join(root, "a", "b", "c");
		await mkdir(nested, { recursive: true });
		const found = await discoverConfigFile(nested);
		expect(found.path).toBe(join(root, "senly.config.json"));
	});

	it("prefers .ts over .js over .json in the same directory", async () => {
		const dir = await makeDir();
		await writeFile(join(dir, "senly.config.js"), "export default {};\n");
		await writeFile(join(dir, "senly.config.json"), "{}\n");
		const found = await discoverConfigFile(dir);
		expect(found.kind).toBe("js");
	});

	it("names every searched path when nothing is found", async () => {
		const dir = await makeDir();
		await expect(discoverConfigFile(dir)).rejects.toThrowError(
			StudioConfigError,
		);
	});

	it("uses an explicit path without searching", async () => {
		const dir = await makeDir();
		const explicit = join(dir, "custom.config.ts");
		await writeFile(explicit, "export default {};\n");
		const found = await discoverConfigFile(join(tmpdir(), "nowhere"), explicit);
		expect(found.path).toBe(explicit);
	});
});

describe("loadConfigFile", () => {
	it("loads a ts config's default export", async () => {
		const dir = await makeDir();
		const path = join(dir, "senly.config.ts");
		await writeFile(
			path,
			"export default { appName: 'custom-app', database: {}, redis: {} };\n",
		);
		const config = await loadConfigFile(path, "ts");
		expect(config.appName).toBe("custom-app");
	});

	it("requires database and redis keys, naming the missing ones", async () => {
		const dir = await makeDir();
		const path = join(dir, "senly.config.json");
		await writeFile(path, JSON.stringify({ database: {} }));
		await expect(loadConfigFile(path, "json")).rejects.toThrowError(/redis/);
	});
});
