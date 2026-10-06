import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { discoverConfig } from "../../src/core/config";
import { CliError } from "../../src/core/errors";
import { useNpxRunner } from "../npx-runner";

useNpxRunner();

const dirs: string[] = [];

const fixture = async (files: Record<string, string>): Promise<string> => {
	const dir = await mkdtemp(join(tmpdir(), "senly-cli-config-"));
	dirs.push(dir);
	for (const [path, content] of Object.entries(files)) {
		const full = join(dir, path);
		await mkdir(join(full, ".."), { recursive: true });
		await writeFile(full, content);
	}
	return dir;
};

const instance = (options: string) =>
	`export const billing = { $schema: { tables: [] }, options: ${options} };\n`;

const captureError = async (promise: Promise<unknown>): Promise<CliError> => {
	try {
		await promise;
	} catch (error) {
		if (error instanceof CliError) return error;
		throw error;
	}
	throw new Error("expected a CliError");
};

afterEach(async () => {
	await Promise.all(
		dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
	);
});

describe("discoverConfig", () => {
	it("finds src/billing.ts exporting billing", async () => {
		const cwd = await fixture({
			"src/billing.ts": instance(
				`{ basePath: "/billing", baseURL: "http://localhost:3000" }`,
			),
		});
		const loaded = await discoverConfig({ cwd });
		expect(loaded.path).toBe(join(cwd, "src/billing.ts"));
		expect(loaded.instance.$schema).toEqual({ tables: [] });
		expect(loaded.basePath).toBe("/billing");
		expect(loaded.baseURL).toBe("http://localhost:3000");
	});

	it("defaults basePath to /api/billing and leaves baseURL unset", async () => {
		const cwd = await fixture({ "lib/billing.ts": instance("{}") });
		const loaded = await discoverConfig({ cwd });
		expect(loaded.path).toBe(join(cwd, "lib/billing.ts"));
		expect(loaded.basePath).toBe("/api/billing");
		expect(loaded.baseURL).toBeUndefined();
	});

	it("lets --config override discovery", async () => {
		const cwd = await fixture({
			"src/billing.ts": instance(`{ basePath: "/discovered" }`),
			"server/payments.ts": instance(`{ basePath: "/explicit" }`),
		});
		const loaded = await discoverConfig({ cwd, config: "server/payments.ts" });
		expect(loaded.path).toBe(join(cwd, "server/payments.ts"));
		expect(loaded.basePath).toBe("/explicit");
	});

	it("falls back to the default export", async () => {
		const cwd = await fixture({
			"billing.ts": `export default { $schema: {}, options: { basePath: "/default" } };\n`,
		});
		expect((await discoverConfig({ cwd })).basePath).toBe("/default");
	});

	it.each([
		"server/utils/billing.ts",
		"src/lib/server/billing.ts",
		"app/lib/billing.server.ts",
		"src/billing.js",
	])("finds the billing file init writes at %s", async (path) => {
		const cwd = await fixture({ [path]: instance(`{ basePath: "/found" }`) });
		const loaded = await discoverConfig({ cwd });
		expect(loaded.path).toBe(join(cwd, path));
		expect(loaded.basePath).toBe("/found");
	});

	it("resolves tsconfig path aliases and reads .env before loading", async () => {
		const cwd = await fixture({
			"tsconfig.json": `{
				// comments are allowed
				"compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"] } },
			}`,
			".env": "SENLY_CLI_TEST_BASE_PATH=/from-env\n",
			"src/settings.ts": `export const basePath = process.env.SENLY_CLI_TEST_BASE_PATH;\n`,
			"src/billing.ts": `import { basePath } from "@/settings";\n${instance("{ basePath }")}`,
		});
		try {
			expect((await discoverConfig({ cwd })).basePath).toBe("/from-env");
		} finally {
			delete process.env.SENLY_CLI_TEST_BASE_PATH;
		}
	});

	it("throws CONFIG_NOT_FOUND with the init command as the fix", async () => {
		const cwd = await fixture({ "package.json": "{}" });
		const error = await captureError(discoverConfig({ cwd }));
		expect(error.code).toBe("CONFIG_NOT_FOUND");
		expect(error.fix).toBe("npx @senly/cli init");
		expect(error.exit).toBe(1);
	});

	it("throws CONFIG_NOT_FOUND for a missing --config path", async () => {
		const cwd = await fixture({ "package.json": "{}" });
		const error = await captureError(
			discoverConfig({ cwd, config: "nope.ts" }),
		);
		expect(error.code).toBe("CONFIG_NOT_FOUND");
		expect(error.fix).toBe("npx @senly/cli init");
		expect(error.why).toContain("--config");
	});

	describe("CONFIG_LOAD_FAILED", () => {
		const argv = process.argv;

		beforeEach(() => {
			process.argv = [
				"node",
				"/bin/senly",
				"migrate",
				"--config",
				"my billing.ts",
			];
		});

		afterEach(() => {
			process.argv = argv;
		});

		it("asks for an edit, then the same command, when the file throws", async () => {
			const broken = await fixture({
				"src/billing.ts": `throw new Error("boom");\n`,
			});
			const thrown = await captureError(discoverConfig({ cwd: broken }));
			expect(thrown.code).toBe("CONFIG_LOAD_FAILED");
			expect(thrown.why).toContain("boom");
			expect(thrown.fix).toBe(
				"edit src/billing.ts, then rerun npx @senly/cli migrate --config 'my billing.ts'",
			);
		});

		it("names the export to add when there is no instance", async () => {
			const empty = await fixture({
				"src/billing.ts": `export const other = 1;\n`,
			});
			const error = await captureError(discoverConfig({ cwd: empty }));
			expect(error.code).toBe("CONFIG_LOAD_FAILED");
			expect(error.fix).toBe(
				"edit src/billing.ts to add `export const billing = createSenly({ ... })`, then rerun npx @senly/cli migrate --config 'my billing.ts'",
			);
		});
	});
});
