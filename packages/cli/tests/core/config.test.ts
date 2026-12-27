import {
	mkdir,
	mkdtemp,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { set } from "@dotenvx/dotenvx";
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

	it("loads a standalone billing configuration in introspection mode", async () => {
		const before = process.env.SENLY_INTROSPECT;
		const cwd = await fixture({
			"billing.ts": `export default {
				kind: "senly.config",
				async create() {
					await Promise.resolve();
					if (process.env.SENLY_INTROSPECT !== "1") throw new Error("unexpected startup");
					return { $schema: { tables: ["invoice"] }, options: { basePath: "/payments" } };
				},
			};`,
		});
		const loaded = await discoverConfig({ cwd });
		expect(loaded.basePath).toBe("/payments");
		expect(loaded.instance.$schema).toEqual({ tables: ["invoice"] });
		expect(process.env.SENLY_INTROSPECT).toBe(before);
	});

	it("does not invoke unrelated factories in a billing file", async () => {
		const cwd = await fixture({
			"billing.ts": `export default {
				kind: "other",
				create: () => ({ $schema: {}, options: {} }),
			};`,
		});
		const error = await captureError(discoverConfig({ cwd }));
		expect(error.reason).toBe("invalid_config");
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

	describe("encrypted .env values", () => {
		const NAME = "SENLY_CLI_TEST_ENCRYPTED";
		const readsSecret = `const value = process.env.${NAME};\n${instance("{ basePath: value }")}`;

		afterEach(() => {
			delete process.env[NAME];
		});

		it("refuses with env_not_decrypted before loading the billing file when no key source exists", async () => {
			const cwd = await fixture({
				".env": `${NAME}="encrypted:BPUpU/Nq+9LWtMnE/0Z7cT8WlrTHLn4DADt/CYdKqY1Zmm0ICkgk"\n`,
				"billing.ts": `throw new Error("billing file loaded");\n`,
			});
			const error = await captureError(discoverConfig({ cwd }));
			expect(error.reason).toBe("env_not_decrypted");
			expect(error.exit).toBe(1);
			expect(error.data).toEqual({ names: [NAME], files: [".env"] });
			expect(error.why).toContain("dotenvx run --");
			expect(process.env[NAME]).toBeUndefined();
		});

		it("uses a decrypted value already in process.env", async () => {
			process.env[NAME] = "/already-decrypted";
			const cwd = await fixture({
				".env": `${NAME}="encrypted:BPUpU/Nq+9LWtMnE/0Z7cT8WlrTHLn4DADt/CYdKqY1Zmm0ICkgk"\n`,
				"billing.ts": readsSecret,
			});
			expect((await discoverConfig({ cwd })).basePath).toBe(
				"/already-decrypted",
			);
		});

		it("decrypts with the project's own @dotenvx/dotenvx and its .env.keys", async () => {
			const cwd = await fixture({ "billing.ts": readsSecret });
			await set(NAME, "/decrypted", {
				path: join(cwd, ".env"),
				envKeysFile: join(cwd, ".env.keys"),
				noArmor: true,
				noNative: true,
			});
			const dotenvx = dirname(
				createRequire(import.meta.url).resolve("@dotenvx/dotenvx/package.json"),
			);
			await mkdir(join(cwd, "node_modules/@dotenvx"), { recursive: true });
			await symlink(dotenvx, join(cwd, "node_modules/@dotenvx/dotenvx"));

			const loaded = await discoverConfig({ cwd });
			expect(loaded.basePath).toBe("/decrypted");
			expect(loaded.envOrigins[NAME]).toBe(".env");
		});

		it("decrypts with DOTENV_PRIVATE_KEY from the environment and no .env.keys", async () => {
			const cwd = await fixture({ "billing.ts": readsSecret });
			const keys = join(cwd, ".env.keys");
			await set(NAME, "/from-env-key", {
				path: join(cwd, ".env"),
				envKeysFile: keys,
				noArmor: true,
				noNative: true,
			});
			const key = (await readFile(keys, "utf8")).match(
				/DOTENV_PRIVATE_KEY="?([0-9a-f]+)/,
			)?.[1];
			await rm(keys);
			const dotenvx = dirname(
				createRequire(import.meta.url).resolve("@dotenvx/dotenvx/package.json"),
			);
			await mkdir(join(cwd, "node_modules/@dotenvx"), { recursive: true });
			await symlink(dotenvx, join(cwd, "node_modules/@dotenvx/dotenvx"));
			process.env.DOTENV_PRIVATE_KEY = key;
			try {
				expect((await discoverConfig({ cwd })).basePath).toBe("/from-env-key");
			} finally {
				delete process.env.DOTENV_PRIVATE_KEY;
			}
		});
	});

	it("throws config_not_found with the init command as the fix", async () => {
		const cwd = await fixture({ "package.json": "{}" });
		const error = await captureError(discoverConfig({ cwd }));
		expect(error.reason).toBe("config_not_found");
		expect(error.fix?.command).toBe("npx @senly/cli init");
		expect(error.fix?.text?.endsWith(":")).toBe(true);
		expect(error.exit).toBe(1);
	});

	it("throws config_not_found for a missing --config path", async () => {
		const cwd = await fixture({ "package.json": "{}" });
		const error = await captureError(
			discoverConfig({ cwd, config: "nope.ts" }),
		);
		expect(error.reason).toBe("config_not_found");
		expect(error.fix?.command).toBe("npx @senly/cli init");
		expect(error.message).toContain("nope.ts");
	});

	describe("invalid_config", () => {
		it("names the file and the cause when it throws", async () => {
			const broken = await fixture({
				"src/billing.ts": `throw new Error("boom");\n`,
			});
			const thrown = await captureError(discoverConfig({ cwd: broken }));
			expect(thrown.reason).toBe("invalid_config");
			expect(thrown.message).toBe("Couldn't load src/billing.ts.");
			expect(thrown.why).toContain("boom");
			expect(thrown.exit).toBe(1);
		});

		it("names the export to add when there is no instance", async () => {
			const empty = await fixture({
				"src/billing.ts": `export const other = 1;\n`,
			});
			const error = await captureError(discoverConfig({ cwd: empty }));
			expect(error.reason).toBe("invalid_config");
			expect(error.message).toBe(
				"src/billing.ts doesn't export a Senly instance.",
			);
			expect(error.rows[0]?.[1]).toContain("createSenly");
		});
	});
});
