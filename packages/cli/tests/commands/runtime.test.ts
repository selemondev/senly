import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { checkRuntime } from "../../src/commands/doctor";
import {
	describeRuntime,
	execInRuntime,
	resolveRuntime,
	type RuntimeExec,
	withoutRuntimeFlag,
} from "../../src/core/runtime";
import { main, runCli } from "../../src/main";
import { useNpxRunner } from "../npx-runner";
import { silentTelemetry } from "../support/cli";
import { type DevApp, json, startDevApp } from "./dev-app";

useNpxRunner();

class ExitCalled extends Error {
	constructor(readonly code: number) {
		super(`process.exit(${code})`);
	}
}

let dir: string;
let app: DevApp | undefined;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "senly-runtime-"));
	await writeFile(
		join(dir, "billing.ts"),
		'export const billing = { $schema: {}, options: { basePath: "/api/billing" } };\n',
	);
});

afterEach(async () => {
	vi.restoreAllMocks();
	await app?.close();
	app = undefined;
	await rm(dir, { recursive: true, force: true });
});

describe("resolveRuntime", () => {
	const resolve = (flag?: string, env: NodeJS.ProcessEnv = {}) =>
		resolveRuntime({ flag, env, cwd: dir });

	it("falls back to Node when nothing names a runtime", async () => {
		expect(await resolve()).toEqual({ name: "node", source: "default" });
	});

	it.each(["bun.lock", "bun.lockb"])("reads %s as Bun", async (lockfile) => {
		await writeFile(join(dir, lockfile), "");
		expect(await resolve()).toEqual({ name: "bun", source: lockfile });
	});

	it("prefers senly.json over a Bun lockfile", async () => {
		await writeFile(join(dir, "bun.lock"), "");
		await writeFile(join(dir, "senly.json"), '{ "runtime": "node" }');
		expect(await resolve()).toEqual({ name: "node", source: "senly.json" });
	});

	it("prefers SENLY_RUNTIME over senly.json", async () => {
		await writeFile(join(dir, "senly.json"), '{ "runtime": "node" }');
		expect(await resolve(undefined, { SENLY_RUNTIME: "bun" })).toEqual({
			name: "bun",
			source: "SENLY_RUNTIME",
		});
	});

	it("prefers --runtime over everything", async () => {
		await writeFile(join(dir, "senly.json"), '{ "runtime": "bun" }');
		expect(await resolve("node", { SENLY_RUNTIME: "bun" })).toEqual({
			name: "node",
			source: "--runtime",
		});
	});

	it("fails with a usage error naming the source of an unknown runtime", async () => {
		await expect(resolve("deno")).rejects.toMatchObject({
			reason: "unknown_runtime",
			exit: 2,
			message: "Can't use the runtime deno. --runtime names it.",
			rows: [["Expected", "node or bun"]],
		});
		await expect(
			resolve(undefined, { SENLY_RUNTIME: "deno" }),
		).rejects.toMatchObject({ data: { source: "SENLY_RUNTIME" } });
	});
});

describe("describeRuntime", () => {
	it("shows the runtime, its version and where the choice came from", () => {
		const versions = { node: "24.1.0", bun: "1.4.3" };
		expect(describeRuntime({ name: "bun", source: "bun.lock" }, versions)).toBe(
			"Bun 1.4.3 (bun.lock)",
		);
		expect(describeRuntime({ name: "node", source: "default" }, versions)).toBe(
			"Node 24.1.0 (default)",
		);
	});
});

describe("withoutRuntimeFlag", () => {
	it("drops --runtime in both spellings and keeps everything else", () => {
		expect(
			withoutRuntimeFlag(["migrate", "--runtime", "bun", "--dry-run"]),
		).toEqual(["migrate", "--dry-run"]);
		expect(withoutRuntimeFlag(["doctor", "--runtime=bun", "--json"])).toEqual([
			"doctor",
			"--json",
		]);
	});
});

describe("checkRuntime", () => {
	it("names where the runtime came from", () => {
		expect(
			checkRuntime(
				{ node: "24.1.0", bun: "1.4.3" },
				{ name: "bun", source: "bun.lock" },
			),
		).toMatchObject({ status: "pass", message: "Bun 1.4.3 (bun.lock)" });
	});

	it("fails on a runtime that is neither Node nor Bun", () => {
		expect(checkRuntime({ node: "24.1.0", deno: "2.5.0" })).toMatchObject({
			status: "fail",
			message: "Deno 2.5.0 isn't supported",
		});
	});
});

describe("a command that loads the billing file", () => {
	interface Ran {
		code: number;
		stdout: string;
		stderr: string;
		exec: ReturnType<typeof vi.fn<RuntimeExec>>;
	}

	const start = async (
		argv: string[],
		options: {
			current: "node" | "bun" | null;
			env?: NodeJS.ProcessEnv;
			code?: number;
		},
	): Promise<Ran> => {
		const stderr: string[] = [];
		const stdout: string[] = [];
		vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
			stdout.push(String(chunk));
			return true;
		});
		vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
			stderr.push(String(chunk));
			return true;
		});
		vi.spyOn(process, "exit").mockImplementation((code) => {
			throw new ExitCalled(Number(code));
		});
		const exec = vi.fn<RuntimeExec>(async () => options.code ?? 0);
		const terminal = { isTTY: false, columns: 80 };
		let code = -1;
		try {
			await runCli(main, [...argv, "--cwd", dir], {
				telemetry: silentTelemetry,
				mode: {
					env: options.env ?? {},
					stdin: terminal,
					stdout: terminal,
					stderr: terminal,
				},
				runtime: { current: options.current, exec },
			});
		} catch (error) {
			if (!(error instanceof ExitCalled)) throw error;
			code = error.code;
		}
		return { code, stdout: stdout.join(""), stderr: stderr.join(""), exec };
	};

	it("restarts in Bun when bun.lock names it and passes the child's exit code through", async () => {
		await writeFile(join(dir, "bun.lock"), "");

		const ran = await start(["clocks", "list"], { current: "node", code: 7 });

		expect(ran.code).toBe(7);
		expect(ran.exec).toHaveBeenCalledTimes(1);
		expect(ran.exec).toHaveBeenCalledWith(
			"bun",
			["clocks", "list", "--cwd", dir],
			"bun.lock",
		);
		expect(ran.stderr).toBe("");
	});

	it.each(["migrate", "generate", "doctor", "agents add", "agents run x"])(
		"restarts %s in the app's runtime",
		async (command) => {
			await writeFile(join(dir, "senly.json"), '{ "runtime": "bun" }');

			const ran = await start(command.split(" "), { current: "node" });

			expect(ran.exec).toHaveBeenCalledTimes(1);
			expect(ran.exec.mock.calls[0]?.[0]).toBe("bun");
			expect(ran.exec.mock.calls[0]?.[2]).toBe("senly.json");
		},
	);

	it("restarts in Node when --runtime node names it over a Bun lockfile", async () => {
		await writeFile(join(dir, "bun.lock"), "");

		const ran = await start(["clocks", "list", "--runtime", "node"], {
			current: "bun",
		});

		expect(ran.exec).toHaveBeenCalledWith(
			"node",
			["clocks", "list", "--runtime", "node", "--cwd", dir],
			"--runtime",
		);
	});

	it("restarts from a runtime that is neither Node nor Bun", async () => {
		const ran = await start(["clocks", "list"], { current: null });

		expect(ran.exec).toHaveBeenCalledWith(
			"node",
			["clocks", "list", "--cwd", dir],
			"default",
		);
	});

	it("stays and shows a Runtime row with its source when it already runs in the right runtime", async () => {
		app = await startDevApp((_request, response) => {
			json(response, 200, { data: [], has_more: false });
		});
		await writeFile(join(dir, "bun.lock"), "");

		const ran = await start(["clocks", "list", "--url", app.url], {
			current: "bun",
			env: { NODE_ENV: "development" },
		});

		expect(ran.exec).not.toHaveBeenCalled();
		expect(ran.stderr).toMatch(/Runtime\s+Bun( \S+)? \(bun\.lock\)/);
	});

	it("runs in place and shows the inherited source when it was restarted already", async () => {
		app = await startDevApp((_request, response) => {
			json(response, 200, { data: [], has_more: false });
		});
		await writeFile(join(dir, "bun.lock"), "");

		const ran = await start(["clocks", "list", "--url", app.url], {
			current: "bun",
			env: { NODE_ENV: "development", SENLY_RUNTIME_REEXEC: "bun.lock" },
		});

		expect(ran.exec).not.toHaveBeenCalled();
		expect(ran.stderr).toMatch(/Runtime\s+Bun( \S+)? \(bun\.lock\)/);
	});

	it("rejects an unknown --runtime with exit 2 before any work", async () => {
		const ran = await start(["clocks", "list", "--runtime", "deno"], {
			current: "node",
		});

		expect(ran.code).toBe(2);
		expect(ran.stderr).toContain("Can't use the runtime deno.");
		expect(ran.exec).not.toHaveBeenCalled();
	});

	it("lists --runtime in the help of commands that load the billing file only", async () => {
		const help = await start(["migrate", "--help"], { current: "node" });
		const init = await start(["init", "--help"], { current: "node" });

		expect(help.stdout).toMatch(/--runtime <RUNTIME>\s+Run in node or bun/);
		expect(init.stdout).not.toContain("--runtime");
	});
});

describe("execInRuntime", () => {
	it("fails with runtime_not_found and --runtime node as the fix when the runtime is missing", async () => {
		vi.stubEnv("PATH", "");

		await expect(
			execInRuntime("bun", ["doctor", "--runtime", "bun"], "bun.lock"),
		).rejects.toMatchObject({
			reason: "runtime_not_found",
			message: "Couldn't find Bun on the PATH. The app runs in Bun.",
			rows: [["Chosen by", "bun.lock"]],
			fix: { command: "npx @senly/cli doctor --runtime node" },
		});
		vi.unstubAllEnvs();
	});
});
