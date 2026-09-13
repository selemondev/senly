import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { StudioInstanceError, resolveInstance } from "../src/server/instance";

const sandboxes: string[] = [];

const makeDir = async (): Promise<string> => {
	const dir = join(
		tmpdir(),
		`senly-studio-instance-${process.pid}-${Math.random().toString(36).slice(2)}`,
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

// The three cases carrying a 30s bound reach resolveInstance's dynamic
// import, which transpiles and loads a TypeScript module out of a temp dir
// through the same transform pipeline the rest of the suite is queueing on:
// 29ms measured in isolation, 5.1s measured on a box running Docker
// containers and sibling suites. Under vitest's 5s default that bound
// reports the machine's load rather than the resolution behaviour, so it is
// widened to a figure only a hang reaches. The two not-found cases throw
// before importing anything and keep the default.

describe("resolveInstance", () => {
	it("resolves a default-exported instance and sets the studio flag on env", async () => {
		const dir = await makeDir();
		const path = join(dir, "src", "senly.ts");
		await mkdir(join(dir, "src"), { recursive: true });
		await writeFile(
			path,
			"export default { options: { appName: 'x', database: {} }, handler: () => {} };\n",
		);
		const env: NodeJS.ProcessEnv = {};
		const resolved = await resolveInstance({ cwd: dir, env });
		expect(resolved.instance.options.appName).toBe("x");
		expect(resolved.path).toBe(path);
		expect(env.SENLY_STUDIO).toBe("1");
	}, 30_000);

	it("finds an instance among named exports", async () => {
		const dir = await makeDir();
		const path = join(dir, "app.ts");
		await writeFile(
			path,
			[
				"export const decoy = { options: { appName: 'decoy' } };",
				"export const senly = { options: { appName: 'named', database: {} }, handler: () => {} };",
				"",
			].join("\n"),
		);
		const resolved = await resolveInstance({
			cwd: dir,
			instancePath: "./app.ts",
			env: {},
		});
		expect(resolved.instance.options.appName).toBe("named");
	}, 30_000);

	it("rejects when the module exports no senly instance", async () => {
		const dir = await makeDir();
		const path = join(dir, "empty.ts");
		await writeFile(path, "export const value = 42;\n");
		const attempt = resolveInstance({
			cwd: dir,
			instancePath: "./empty.ts",
			env: {},
		});
		await expect(attempt).rejects.toThrowError(StudioInstanceError);
		await expect(attempt).rejects.toThrowError(path);
		await expect(attempt).rejects.toThrowError(
			"it has both `handler` and `options.database`",
		);
	}, 30_000);

	it("rejects naming the default path when no instance module exists", async () => {
		const dir = await makeDir();
		const defaultAttempt = resolveInstance({ cwd: dir, env: {} });
		await expect(defaultAttempt).rejects.toThrowError(StudioInstanceError);
		await expect(defaultAttempt).rejects.toThrowError(
			"no instance path given; tried the default ./src/senly.ts",
		);
	});

	it("rejects naming an explicit path that does not exist", async () => {
		const dir = await makeDir();
		const missing = join(dir, "nope.ts");
		const attempt = resolveInstance({
			cwd: dir,
			instancePath: missing,
			env: {},
		});
		await expect(attempt).rejects.toThrowError(StudioInstanceError);
		await expect(attempt).rejects.toThrowError(missing);
		// The explicit-path branch names the given path and must not claim a
		// default was tried.
		await expect(attempt).rejects.not.toThrowError("tried the default");
	});
});
