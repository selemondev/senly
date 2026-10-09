import { afterEach, describe, expect, it, vi } from "vitest";

import { cli, invokingRunner, quote } from "../../src/core/runner";

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("invokingRunner", () => {
	it.each([
		["bun/1.4.0 npm/? node/v26.3.0 linux x64", "bun"],
		["pnpm/11.25.0 npm/? node/v26.8.1 linux x64", "pnpm"],
		["npm/11.19.0 node/v26.8.1 linux x64 workspaces/false", "npm"],
		["yarn/4.5.0 npm/? node/v22.0.0 linux x64", "yarn"],
		["yarn/1.22.19 npm/? node/v22.0.0 linux x64", "npm"],
	])("reads %s", (agent, runner) => {
		expect(invokingRunner({ npm_config_user_agent: agent })).toBe(runner);
	});

	it.each([
		["/home/me/.bun/bin/bun", "bun"],
		["/usr/lib/node_modules/pnpm/bin/pnpm.cjs", "pnpm"],
		["/usr/lib/node_modules/npm/bin/npm-cli.js", "npm"],
		["/repo/.yarn/releases/yarn-4.5.0.cjs", "yarn"],
	])("falls back to npm_execpath %s", (execPath, runner) => {
		expect(invokingRunner({ npm_execpath: execPath })).toBe(runner);
	});

	it("is undefined when no package manager started the process", () => {
		expect(invokingRunner({})).toBeUndefined();
	});
});

describe("cli", () => {
	it("uses the runner that started the process", () => {
		vi.stubEnv("npm_config_user_agent", "bun/1.4.0 npm/? node/v26.3.0");
		expect(cli("doctor")).toBe("bunx @senly/cli doctor");
		vi.stubEnv("npm_config_user_agent", "pnpm/11.25.0 npm/? node/v26.8.1");
		expect(cli("migrate", "--yes")).toBe("pnpm dlx @senly/cli migrate --yes");
	});

	it("defaults to npx", () => {
		vi.stubEnv("npm_config_user_agent", undefined);
		vi.stubEnv("npm_execpath", undefined);
		expect(cli("init")).toBe("npx @senly/cli init");
	});
});

describe("quote", () => {
	it("leaves plain words alone", () => {
		expect(quote("src/billing.ts", "linux")).toBe("src/billing.ts");
		expect(quote("src/billing.ts", "win32")).toBe("src/billing.ts");
	});

	it("single-quotes for POSIX shells", () => {
		expect(quote("it's done", "darwin")).toBe(`'it'\\''s done'`);
	});

	it("double-quotes on Windows, doubling inner quotes", () => {
		expect(quote(`add a "Pro" plan`, "win32")).toBe(`"add a ""Pro"" plan"`);
	});
});
