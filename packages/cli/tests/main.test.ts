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
			const script = fileURLToPath(
				new URL("./fixtures/load-config-cli.ts", import.meta.url),
			);
			// spawn's own timeout kills a hung child so the test fails on the exit code instead of leaking a process.
			const child = spawn(
				process.execPath,
				["--import", "jiti/register", script, cwd],
				{ cwd: fileURLToPath(new URL("..", import.meta.url)), timeout: 15_000 },
			);
			let out = "";
			child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
				out += chunk;
			});
			const [code] = await once(child, "close");
			expect(code).toBe(0);
			expect(JSON.parse(out)).toEqual({
				ok: true,
				data: { basePath: "/api/billing" },
			});
		} finally {
			await rm(cwd, { recursive: true, force: true });
		}
	}, 30_000);
});
