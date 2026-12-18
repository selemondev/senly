import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CLI_ERROR_AGENT } from "../src/core/error-agents";
import { CliError, nextStep } from "../src/core/errors";
import { defineCommand } from "../src/framework/command";
import { runCli } from "../src/framework/run";
import { main } from "../src/main";
import { useNpxRunner } from "./npx-runner";
import { runMain, silentTelemetry } from "./support/cli";

class ExitCalled extends Error {
	constructor(readonly code: number) {
		super(`process.exit(${code})`);
	}
}

let stdout: string[];
let stderr: string[];

beforeEach(() => {
	stdout = [];
	stderr = [];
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
});

afterEach(() => {
	vi.restoreAllMocks();
});

useNpxRunner();

const refuse = defineCommand({
	name: "refuse",
	summary: "Refuse to run",
	options: {
		name: { type: "string", hint: "<NAME>", summary: "Name the refusal" },
		loud: {
			type: "boolean",
			short: "l",
			negatable: true,
			summary: "Raise the volume",
		},
	},
	examples: ["npx @senly/cli refuse --name stop"],
	notes: ["Refuses every time."],
	run: async () => {
		throw new CliError({
			reason: "app_not_local",
			message: "Can't run against a remote app.",
			rows: [["App", "https://shop.example.com"]],
			fix: { text: "Run:", command: "npx @senly/cli refuse --name stop" },
			data: { url: "https://shop.example.com" },
		});
	},
});

const root = defineCommand({
	name: "senly",
	summary: "Root summary",
	commands: {
		help: {
			summary: "Show help for a command",
			group: "Settings",
			load: () => import("../src/commands/help").then((m) => m.default),
		},
		refuse: {
			summary: "Refuse to run",
			group: "Settings",
			load: async () => refuse,
		},
		done: {
			summary: "Finish",
			group: "Settings",
			aliases: ["finished"],
			load: async () =>
				defineCommand({
					name: "done",
					summary: "Finish",
					result: undefined,
					run: async () => ({
						json: { thing: { id: "thing_1" }, outcome: "created" },
						text: "thing_1",
						warnings: [
							{ reason: "old_thing", message: "An old thing exists." },
						],
						next: [nextStep("Inspect it", "npx @senly/cli inspect thing_1")],
					}),
				}),
		},
		crash: {
			summary: "Throw a plain error",
			group: "Settings",
			load: async () =>
				defineCommand({
					name: "crash",
					summary: "Throw a plain error",
					run: async () => {
						throw new Error("kaboom");
					},
				}),
		},
		cancel: {
			summary: "Cancel",
			group: "Settings",
			load: async () =>
				defineCommand({
					name: "cancel",
					summary: "Cancel",
					run: async () => {
						throw new CliError({ reason: "canceled", message: "Canceled." });
					},
				}),
		},
		group: {
			summary: "A group",
			group: "Settings",
			load: async () =>
				defineCommand({
					name: "group",
					summary: "A group",
					commands: {
						leaf: {
							summary: "A leaf",
							load: async () =>
								defineCommand({
									name: "leaf",
									summary: "A leaf",
									args: {
										target: { summary: "Thing to act on", required: true },
									},
									run: async ({ args }) => ({ json: { target: args.target } }),
								}),
						},
					},
				}),
		},
	},
});

const run = async (
	argv: string[],
	options: Parameters<typeof runCli>[2] = {},
): Promise<number> => {
	try {
		await runCli(root, argv, {
			telemetry: silentTelemetry,
			mode: { env: { TERM: "xterm-256color" } },
			...options,
		});
		return -1;
	} catch (thrown) {
		if (thrown instanceof ExitCalled) return thrown.code;
		throw thrown;
	}
};

const out = (): string => stdout.join("");
const err = (): string => stderr.join("");

describe("runCli errors", () => {
	it.each(Object.getOwnPropertyNames(Object.prototype))(
		"rejects inherited command %s as a usage error",
		async (name) => {
			expect(await run(["group", name, "--json"])).toBe(2);
			expect(JSON.parse(err())).toMatchObject({
				reason: "unknown_command",
				data: { command: name },
			});
		},
	);

	it("exits 2 with a usage error for an unknown command, suggesting one close match", async () => {
		expect(await run(["refus", "--json"])).toBe(2);
		expect(out()).toBe("");
		expect(JSON.parse(err())).toMatchObject({
			status: "action_required",
			reason: "unknown_command",
			message: "Unknown command refus for npx @senly/cli.",
			data: { command: "refus" },
			next: [
				{ command: "npx @senly/cli help", argv: ["npx", "@senly/cli", "help"] },
			],
		});
		expect(await run(["refus"])).toBe(2);
		expect(err()).toContain("Did you mean");
		expect(err()).toContain("refuse");
	});

	it("exits with the exit code of the error's class", async () => {
		expect(await run(["refuse", "--json"])).toBe(1);
		expect(out()).toBe("");
		expect(JSON.parse(err())).toEqual({
			status: "error",
			reason: "app_not_local",
			message: "Can't run against a remote app.",
			next: [
				{
					command: "npx @senly/cli refuse --name stop",
					argv: ["npx", "@senly/cli", "refuse", "--name", "stop"],
					when: "Run:",
				},
			],
			data: { url: "https://shop.example.com" },
			retryable: false,
			agent: CLI_ERROR_AGENT.app_not_local,
		});
	});

	it("exits 130 when a command is canceled", async () => {
		expect(await run(["cancel"])).toBe(130);
		expect(err()).toContain("Canceled.");
	});

	it("exits 1 with internal_error for an unexpected error and keeps the stack for --debug", async () => {
		expect(await run(["crash", "--json"])).toBe(1);
		expect(JSON.parse(err())).toMatchObject({
			status: "error",
			reason: "internal_error",
			agent: CLI_ERROR_AGENT.internal_error,
		});
		stderr.length = 0;
		expect(await run(["crash", "--debug"])).toBe(1);
		expect(err()).toContain("kaboom");
		expect(err()).toContain("Error: kaboom");
	});

	it("prints a human error as headline, detail rows, blank line, then the command", async () => {
		expect(await run(["refuse"])).toBe(1);
		expect(out()).toBe("");
		expect(err()).toBe(
			[
				"✗ Can't run against a remote app.",
				"  App             https://shop.example.com",
				"",
				"Run:",
				"    npx @senly/cli refuse --name stop",
				"",
			].join("\n"),
		);
	});
});

describe("runCli options", () => {
	it("names an unknown option, suggests one close match and prints no usage", async () => {
		expect(await run(["refuse", "--nme", "x", "--json"])).toBe(2);
		expect(out()).toBe("");
		const doc = JSON.parse(err());
		expect(doc).toMatchObject({
			status: "action_required",
			reason: "unknown_option",
			message: "Unknown option --nme for npx @senly/cli refuse.",
			next: [{ command: "npx @senly/cli help refuse" }],
		});
		expect(await run(["refuse", "--nme", "x"])).toBe(2);
		expect(err()).toContain("Did you mean    --name");
		expect(err()).not.toContain("Usage");
	});

	it("suggests nothing when no option is close", async () => {
		expect(await run(["refuse", "--zzzzzz"])).toBe(2);
		expect(err()).not.toContain("Did you mean");
	});

	it("names an unknown short option", async () => {
		expect(await run(["refuse", "-q"])).toBe(2);
		expect(err()).toContain("Unknown option -q");
	});

	it("exits 2 for a missing value, a missing argument and an extra argument", async () => {
		expect(await run(["refuse", "--name"])).toBe(2);
		expect(err()).toContain("--name");
		stderr.length = 0;
		expect(await run(["group", "leaf"])).toBe(2);
		expect(err()).toContain("Missing <target>");
		stderr.length = 0;
		expect(await run(["group", "leaf", "a", "b"])).toBe(2);
		expect(err()).toContain("Unexpected argument b");
	});

	it("accepts defined options, negations, = values, values that start with a dash and --", async () => {
		expect(
			await run([
				"refuse",
				"-l",
				"--no-loud",
				"--cwd=-odd-dir",
				"--config=billing.ts",
				"--name=--odd",
				"--",
				"--literal",
			]),
		).toBe(2);
		expect(err()).toContain("Unexpected argument --literal");
	});

	it("accepts a global option before the command", async () => {
		expect(await run(["--json", "group", "leaf", "x"])).toBe(0);
		expect(JSON.parse(out())).toEqual({ target: "x" });
	});
});

describe("runCli help", () => {
	it("prints the same help for --help, -h and help at every depth, with exit 0", async () => {
		const forms = [
			["refuse", "--help"],
			["refuse", "-h"],
			["help", "refuse"],
		];
		const helps: string[] = [];
		for (const argv of forms) {
			stdout.length = 0;
			expect(await run(argv)).toBe(0);
			helps.push(out());
			expect(err()).toBe("");
		}
		expect(new Set(helps).size).toBe(1);
		const [text] = helps;
		const headings = [
			"Usage",
			"Options",
			"Examples",
			"Global Options",
			"Notes",
			"Learn more",
		];
		let at = -1;
		for (const heading of headings) {
			const found = text?.indexOf(`\n${heading}\n`) ?? -1;
			expect(found, heading).toBeGreaterThan(at);
			at = found;
		}
		expect(text).toContain("--name <NAME>");
		expect(text).toContain("-l, --loud, --no-loud");
		expect(text).toContain("npx @senly/cli refuse --name stop");
		expect(text?.indexOf("--loud")).toBeLessThan(text?.indexOf("--name") ?? 0);

		stdout.length = 0;
		await run(["group", "leaf", "--help"]);
		const leaf = out();
		stdout.length = 0;
		await run(["help", "group", "leaf"]);
		expect(out()).toBe(leaf);
		expect(leaf).toContain("Arguments");
		expect(leaf).toContain("<target>");
	});

	it("prints root help for no arguments and for a group without an action, with exit 0", async () => {
		expect(await run([])).toBe(0);
		expect(out()).toContain("Root summary");
		expect(out()).toContain("Settings");
		stdout.length = 0;
		expect(await run(["group"])).toBe(0);
		expect(out()).toContain("leaf");
		expect(out()).toContain("A leaf");
	});

	it("prints help on stdout with no ANSI when color is off", async () => {
		expect(await run(["refuse", "--help", "--no-color"])).toBe(0);
		expect(out()).not.toContain("\u001B[");
	});

	it("fails help for an unknown command with exit 2", async () => {
		expect(await run(["help", "nope"])).toBe(2);
		expect(out()).toBe("");
	});

	it("prints the version", async () => {
		expect(await run(["--version"])).toBe(0);
		expect(out()).toMatch(/^\d+\.\d+\.\d+/);
		stdout.length = 0;
		expect(await run(["-v", "--json"])).toBe(0);
		expect(JSON.parse(out())).toEqual({ version: expect.any(String) });
	});
});

describe("runCli results", () => {
	it("prints only the result on stdout and everything else on stderr", async () => {
		expect(await run(["done"])).toBe(0);
		expect(out()).toBe("thing_1\n");
		expect(err()).toContain("! An old thing exists.");
		expect(err()).toContain("Inspect it:");
		expect(err()).toContain("    npx @senly/cli inspect thing_1");
	});

	it("prints one JSON document with warnings and next steps", async () => {
		expect(await run(["done", "--json"])).toBe(0);
		expect(JSON.parse(out())).toEqual({
			thing: { id: "thing_1" },
			outcome: "created",
			warnings: [{ reason: "old_thing", message: "An old thing exists." }],
			next: [
				{
					command: "npx @senly/cli inspect thing_1",
					argv: ["npx", "@senly/cli", "inspect", "thing_1"],
					when: "Inspect it",
				},
			],
		});
	});

	it("resolves a command alias", async () => {
		expect(await run(["finished"])).toBe(0);
		expect(out()).toBe("thing_1\n");
	});
});

describe("runCli with the real command tree", () => {
	it("lists every command grouped by task on stdout with exit 0 and loads no billing file", async () => {
		const result = await runMain(["--help"]);
		expect(result.code).toBe(0);
		expect(result.stderr).toBe("");
		for (const group of [
			"Set up",
			"Database",
			"Test payments",
			"Coding agents",
			"Settings",
		]) {
			expect(result.stdout).toContain(group);
		}
		expect(Object.keys(main.commands ?? {})).toEqual(
			expect.arrayContaining(["init", "migrate", "doctor", "help"]),
		);
	});

	it("runs `help migrate` offline with exit 0", async () => {
		const viaHelp = await runMain(["help", "migrate"]);
		const viaFlag = await runMain(["migrate", "--help"]);
		expect(viaHelp.code).toBe(0);
		expect(viaHelp.stdout).toBe(viaFlag.stdout);
		expect(viaHelp.stdout).toContain("npx @senly/cli migrate");
	}, 60_000);

	it("keeps each command entry's summary equal to the command's own", async () => {
		const walk = async (
			entries: NonNullable<typeof main.commands>,
			path: string[],
		): Promise<void> => {
			for (const [name, entry] of Object.entries(entries)) {
				const cmd = await entry.load();
				expect(cmd.summary, [...path, name].join(" ")).toBe(entry.summary);
				expect(cmd.name, [...path, name].join(" ")).toBe(name);
				if (cmd.commands !== undefined) {
					await walk(cmd.commands, [...path, name]);
				}
			}
		};
		await walk(main.commands ?? {}, []);
	}, 60_000);
});

describe("runCli in a real process", () => {
	const runFixture = async (
		fixture: string,
		arg: string,
	): Promise<{ code: number | null; out: string; err: string }> => {
		const script = fileURLToPath(
			new URL(`./fixtures/${fixture}`, import.meta.url),
		);
		const child = spawn(
			process.execPath,
			["--import", "jiti/register", script, arg],
			{
				cwd: fileURLToPath(new URL("..", import.meta.url)),
				env: { ...process.env, SENLY_TELEMETRY: "0" },
				timeout: 45_000,
			},
		);
		let stdoutText = "";
		let stderrText = "";
		child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
			stdoutText += chunk;
		});
		child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
			stderrText += chunk;
		});
		const [code] = await once(child, "close");
		return { code, out: stdoutText, err: stderrText };
	};

	it("exits 0 even when the billing file holds the event loop open", async () => {
		const cwd = await mkdtemp(join(tmpdir(), "senly-cli-open-handle-"));
		try {
			await mkdir(join(cwd, "src"));
			await writeFile(
				join(cwd, "src/billing.ts"),
				"setInterval(() => {}, 1000);\nexport const billing = { $schema: {}, options: {} };\n",
			);
			const { code, out } = await runFixture("load-config-cli.ts", cwd);
			expect(code).toBe(0);
			expect(JSON.parse(out)).toEqual({ basePath: "/api/billing" });
		} finally {
			await rm(cwd, { recursive: true, force: true });
		}
	}, 60_000);

	it("writes a json result larger than a pipe buffer in full before exiting", async () => {
		const { code, out } = await runFixture("large-output-cli.ts", "succeed");
		expect(code).toBe(0);
		expect(JSON.parse(out)).toEqual({ big: "x".repeat(300_000) });
	}, 60_000);

	it("writes a json error larger than a pipe buffer in full to stderr before exiting", async () => {
		const {
			code,
			out,
			err: errText,
		} = await runFixture("large-output-cli.ts", "fail");
		expect(code).toBe(1);
		expect(out).toBe("");
		expect(JSON.parse(errText)).toMatchObject({
			status: "error",
			reason: "internal_error",
			data: { big: "x".repeat(300_000) },
		});
	}, 60_000);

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
			const command =
				runtime === "node"
					? `${JSON.stringify(process.execPath)} --import jiti/register`
					: "bun";
			const redirect = mode === "fail" ? "2>&1 >/dev/null" : "";
			const child = spawn(
				"bash",
				[
					"-o",
					"pipefail",
					"-c",
					`${command} ${JSON.stringify(script)} ${mode} ${redirect} | (sleep 1; cat)`,
				],
				{
					cwd: fileURLToPath(new URL("..", import.meta.url)),
					env: { ...process.env, SENLY_TELEMETRY: "0" },
					timeout: 45_000,
				},
			);
			let text = "";
			child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
				text += chunk;
			});
			const [code] = await once(child, "close");
			expect(code).toBe(exit);
			const doc = JSON.parse(text);
			expect(mode === "succeed" ? doc.big : doc.data.big).toBe(
				"x".repeat(300_000),
			);
		},
		60_000,
	);
});
