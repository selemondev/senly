import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { resolveInstance } from "../src/server/instance";
import { StudioInstanceError } from "../src/server/instance-error";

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

describe("resolveInstance", () => {
	it("resolves a default-exported instance and sets the studio flag on env", async () => {
		const dir = await makeDir();
		const path = join(dir, "src", "billing.ts");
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

	it("prefers billing and then the default when a module exports multiple instances", async () => {
		const cwd = await makeDir();
		const source = `const make=(appName)=>({options:{appName,database:{}},handler:()=>{}});
		export const alpha=make("other");
		export default make("default");`;
		await writeFile(join(cwd, "app.ts"), source);
		await writeFile(
			join(cwd, "billing.ts"),
			source + 'export const billing=make("billing");',
		);
		expect(
			(await resolveInstance({ cwd, env: {} })).instance.options.appName,
		).toBe("billing");
		expect(
			(await resolveInstance({ cwd, env: {}, instancePath: "app.ts" })).instance
				.options.appName,
		).toBe("default");
	});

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

	it("opens the standalone instance from a billing configuration", async () => {
		const dir = await makeDir();
		await writeFile(
			join(dir, "billing.ts"),
			`export default {
				kind: "senly.config",
				create: async () => ({
					options: { appName: "Acme", database: {} },
					handler: () => new Response("OK"),
				}),
			};`,
		);
		const { instance } = await resolveInstance({ cwd: dir, env: {} });
		expect(instance.options.appName).toBe("Acme");
	});

	it("rejects a billing configuration that creates an instance without a database", async () => {
		const dir = await makeDir();
		await writeFile(
			join(dir, "billing.ts"),
			`export default {
				kind: "senly.config",
				create: async () => ({ options: {}, handler: () => {} }),
			};`,
		);
		await expect(resolveInstance({ cwd: dir, env: {} })).rejects.toThrowError(
			StudioInstanceError,
		);
	});

	it.each([
		[
			"app.mts",
			"export const senly: { handler: () => void } & Record<string, unknown> =",
		],
		[
			"app.tsx",
			"export const senly: { handler: () => void } & Record<string, unknown> =",
		],
		["app.js", "export const senly ="],
		["app.mjs", "export const senly ="],
	])(
		"loads an instance from %s",
		async (file, declaration) => {
			const dir = await makeDir();
			await writeFile(
				join(dir, file),
				`${declaration} { options: { appName: '${file}', database: {} }, handler: () => {} };\n`,
			);
			const resolved = await resolveInstance({
				cwd: dir,
				instancePath: `./${file}`,
				env: {},
			});
			expect(resolved.instance.options.appName).toBe(file);
		},
		30_000,
	);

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

	it("rejects listing every billing file it tried when no instance module exists", async () => {
		const dir = await makeDir();
		const defaultAttempt = resolveInstance({ cwd: dir, env: {} });
		await expect(defaultAttempt).rejects.toThrowError(StudioInstanceError);
		await expect(defaultAttempt).rejects.toThrowError(
			`No instance path given; tried ${join(dir, "src/billing.ts")}, ${join(dir, "lib/billing.ts")}, ${join(dir, "billing.ts")}`,
		);
		await expect(defaultAttempt).rejects.toThrowError(
			"Pass the billing file, e.g. `npx @senly/studio ./src/billing.ts`",
		);
		await expect(
			resolveInstance({
				cwd: dir,
				env: { npm_config_user_agent: "bun/1.3.0 npm/? node/v22" },
			}),
		).rejects.toThrowError("e.g. `bunx @senly/studio ./src/billing.ts`");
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
		await expect(attempt).rejects.not.toThrowError("tried the default");
	});
});
