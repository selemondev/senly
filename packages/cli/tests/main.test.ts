import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { defineCommand } from "citty";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CliError } from "../src/core/errors";
import { sharedArgs } from "../src/core/flags";
import { runCli } from "../src/main";
import { useNpxRunner } from "./npx-runner";

let stdout: string[];
let logged: string[];

class ExitCalled extends Error {
	constructor(readonly code: number) {
		super(`process.exit(${code})`);
	}
}

beforeEach(() => {
	stdout = [];
	logged = [];
	vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
		stdout.push(String(chunk));
		return true;
	});
	vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
		logged.push(args.join(" "));
	});
	vi.spyOn(process, "exit").mockImplementation((code) => {
		throw new ExitCalled(Number(code));
	});
});

afterEach(() => {
	vi.restoreAllMocks();
});

useNpxRunner();

const root = defineCommand({
	meta: { name: "npx @senly/cli", description: "root" },
	subCommands: {
		refuse: () =>
			defineCommand({
				meta: { name: "refuse", description: "Refuses to run" },
				args: { ...sharedArgs },
				run: () => {
					throw new CliError({
						code: "UNSAFE",
						message: "m",
						why: "w",
						fix: "f",
						exit: 3,
					});
				},
			}),
		done: defineCommand({
			meta: { name: "done", description: "Finishes" },
			run: () => {},
		}),
		crash: defineCommand({
			meta: { name: "crash", description: "Throws a plain error" },
			args: { ...sharedArgs },
			run: () => {
				throw new Error("kaboom");
			},
		}),
	},
});

const exitOf = async (rawArgs: string[]): Promise<number | "none"> => {
	try {
		await runCli(root, rawArgs);
		return "none";
	} catch (thrown) {
		if (thrown instanceof ExitCalled) return thrown.code;
		throw thrown;
	}
};

describe("runCli", () => {
	it("exits 2 with a usage error for an unknown command", async () => {
		expect(await exitOf(["nope", "--json"])).toBe(2);
		expect(JSON.parse(stdout.join(""))).toMatchObject({
			ok: false,
			error: {
				code: "USAGE",
				message: "Unknown command nope",
				fix: "npx @senly/cli --help",
			},
		});
	});

	it("exits with the CliError's own code", async () => {
		expect(await exitOf(["refuse", "--json"])).toBe(3);
		expect(JSON.parse(stdout.join(""))).toMatchObject({
			ok: false,
			error: { code: "UNSAFE" },
		});
	});

	it("exits 1 for an unexpected error", async () => {
		expect(await exitOf(["crash", "--json"])).toBe(1);
		expect(JSON.parse(stdout.join(""))).toMatchObject({
			ok: false,
			error: { code: "UNEXPECTED", why: "kaboom" },
		});
	});

	it("exits 2 naming an unknown flag, without running the command", async () => {
		// refuse exits 3 when it runs.
		expect(await exitOf(["refuse", "--bogus-flag", "--json"])).toBe(2);
		expect(JSON.parse(stdout.join(""))).toMatchObject({
			ok: false,
			error: {
				code: "UNKNOWN_FLAG",
				message: expect.stringContaining("--bogus-flag"),
				fix: "npx @senly/cli refuse --help",
			},
		});
	});

	it("names an unknown short flag", async () => {
		expect(await exitOf(["refuse", "-yq", "--json"])).toBe(2);
		expect(JSON.parse(stdout.join("")).error.message).toContain("-q");
	});

	it("accepts defined flags, aliases, negations and values that start with a dash", async () => {
		expect(
			await exitOf([
				"refuse",
				"-y",
				"--no-yes",
				"--cwd",
				"-odd-dir",
				"--config=billing.ts",
				"--json",
			]),
		).toBe(3);
	});

	it("shows a subcommand's usage for --help", async () => {
		expect(await exitOf(["refuse", "--help"])).toBe("none");
		const usage = logged.join("\n");
		expect(usage).toContain("Refuses to run");
		expect(usage).toContain("--json");
		expect(usage).toContain("--config");
	});

	it("exits 0 once a command finishes", async () => {
		expect(await exitOf(["done"])).toBe(0);
	});
});

describe("runCli in a real process", () => {
	// spawn's own timeout kills a hung child so a test fails on the exit code instead of leaking a process.
	const runFixture = async (
		fixture: string,
		arg: string,
	): Promise<{ code: number | null; out: string }> => {
		const script = fileURLToPath(
			new URL(`./fixtures/${fixture}`, import.meta.url),
		);
		const child = spawn(
			process.execPath,
			["--import", "jiti/register", script, arg],
			{
				cwd: fileURLToPath(new URL("..", import.meta.url)),
				timeout: 15_000,
			},
		);
		let out = "";
		child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
			out += chunk;
		});
		const [code] = await once(child, "close");
		return { code, out };
	};

	it("exits 0 even when the billing file holds the event loop open", async () => {
		const cwd = await mkdtemp(join(tmpdir(), "senly-cli-open-handle-"));
		try {
			await mkdir(join(cwd, "src"));
			// The interval stands in for a Redis or database client the user's billing file creates at module scope; it is
			// never awaited, only kept open so a missing exit would hang the child.
			await writeFile(
				join(cwd, "src/billing.ts"),
				"setInterval(() => {}, 1000);\nexport const billing = { $schema: {}, options: {} };\n",
			);
			const { code, out } = await runFixture("load-config-cli.ts", cwd);
			expect(code).toBe(0);
			expect(JSON.parse(out)).toEqual({
				ok: true,
				data: { basePath: "/api/billing" },
			});
		} finally {
			await rm(cwd, { recursive: true, force: true });
		}
	}, 30_000);

	it("writes a json result larger than a pipe buffer in full before exiting", async () => {
		const { code, out } = await runFixture("large-output-cli.ts", "succeed");
		expect(code).toBe(0);
		expect(JSON.parse(out)).toEqual({
			ok: true,
			data: { big: "x".repeat(300_000) },
		});
	}, 30_000);

	it("writes a json error larger than a pipe buffer in full before exiting", async () => {
		const { code, out } = await runFixture("large-output-cli.ts", "fail");
		expect(code).toBe(1);
		expect(JSON.parse(out)).toMatchObject({
			ok: false,
			error: { code: "BIG", why: "x".repeat(300_000) },
		});
	}, 30_000);

	// The consumer sleeps before reading so the pipe fills and the CLI's writes back up, as with a slow `| jq`. A real
	// delay is the point: only a reader that lags the writer exposes output lost at process.exit. Bun's fail path is
	// not covered: Output.fail can't wait for a drain, and error documents are far below a pipe buffer.
	it.each([
		["node", "succeed", 0],
		["node", "fail", 1],
		["bun", "succeed", 0],
	] as const)(
		"%s: a %s json document survives a slow reader",
		async (runtime, mode, exit) => {
			const script = fileURLToPath(
				new URL("./fixtures/large-output-cli.ts", import.meta.url),
			);
			const run =
				runtime === "node"
					? `${JSON.stringify(process.execPath)} --import jiti/register`
					: "bun";
			const child = spawn(
				"bash",
				[
					"-o",
					"pipefail",
					"-c",
					`${run} ${JSON.stringify(script)} ${mode} | (sleep 1; cat)`,
				],
				{ cwd: fileURLToPath(new URL("..", import.meta.url)), timeout: 15_000 },
			);
			let out = "";
			child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
				out += chunk;
			});
			const [code] = await once(child, "close");
			expect(code).toBe(exit);
			const doc = JSON.parse(out);
			expect(mode === "succeed" ? doc.data.big : doc.error.why).toBe(
				"x".repeat(300_000),
			);
		},
		30_000,
	);
});
