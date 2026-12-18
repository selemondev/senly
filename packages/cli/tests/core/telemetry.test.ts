import type { CliCommandProperties } from "@senly/telemetry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { canceled, CliError } from "../../src/core/errors";
import { type CliTelemetry, noteRun } from "../../src/core/telemetry";
import { type Command, defineCommand } from "../../src/framework/command";
import { runCli } from "../../src/main";
import { useNpxRunner } from "../npx-runner";

class ExitCalled extends Error {
	constructor(readonly code: number) {
		super(`process.exit(${code})`);
	}
}

let events: string[];
let stderr: string[];

beforeEach(() => {
	events = [];
	stderr = [];
	vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
		events.push(`stdout:${String(chunk)}`);
		return true;
	});
	vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
		stderr.push(String(chunk));
		return true;
	});
	vi.spyOn(console, "log").mockImplementation(() => {});
	vi.spyOn(process, "exit").mockImplementation((code) => {
		events.push(`exit:${Number(code)}`);
		throw new ExitCalled(Number(code));
	});
});

afterEach(() => {
	vi.restoreAllMocks();
});

useNpxRunner();

interface SentTelemetry {
	properties: CliCommandProperties;
	cwd: string | undefined;
}

const fakeTelemetry = (
	opts: { notice?: boolean } = {},
): CliTelemetry & {
	sent: SentTelemetry[];
	marked: number;
} => {
	let notice = opts.notice ?? false;
	const sent: SentTelemetry[] = [];
	const fake = {
		sent,
		marked: 0,
		shouldShowNotice: async () => notice,
		markNoticeShown: async () => {
			fake.marked++;
			notice = false;
		},
		send: async (properties: CliCommandProperties, cwd: string | undefined) => {
			events.push("send");
			fake.sent.push({ properties, cwd });
		},
	};
	return fake;
};

const entry = (summary: string, command: Command) => ({
	summary,
	load: async () => command,
});

const greet = defineCommand({
	name: "greet",
	summary: "Prints a line",
	args: { name: { summary: "Who to greet" } },
	options: {
		"package-manager": {
			type: "string",
			short: "p",
			hint: "<NAME>",
			summary: "Pick a package manager",
		},
		yes: { type: "boolean", negatable: true, summary: "Skip questions" },
	},
	run: async () => {
		process.stdout.write("hello\n");
	},
});

const root = defineCommand({
	name: "npx @senly/cli",
	summary: "root",
	commands: {
		greet: entry("Prints a line", greet),
		clock: entry(
			"Clocks",
			defineCommand({
				name: "clock",
				summary: "Clocks",
				commands: {
					advance: entry(
						"Advances",
						defineCommand({
							name: "advance",
							summary: "Advances",
							run: async () => {},
						}),
					),
				},
			}),
		),
		refuse: entry(
			"Refuses",
			defineCommand({
				name: "refuse",
				summary: "Refuses",
				run: async () => {
					throw new CliError({
						reason: "production_app",
						message: "m",
						why: "w",
						fix: { text: "Run:", command: "f" },
					});
				},
			}),
		),
		abort: entry(
			"User aborts a prompt",
			defineCommand({
				name: "abort",
				summary: "User aborts a prompt",
				run: async () => {
					throw canceled();
				},
			}),
		),
		decline: entry(
			"User answers no",
			defineCommand({
				name: "decline",
				summary: "User answers no",
				run: async () => {
					noteRun({ outcome: "cancelled" });
				},
			}),
		),
		checks: entry(
			"Reports a failed check",
			defineCommand({
				name: "checks",
				summary: "Reports a failed check",
				run: async () => {
					noteRun({ outcome: "failure", database: "mysql", redis: "upstash" });
				},
			}),
		),
		interrupted: entry(
			"Stopped with Ctrl+C",
			defineCommand({
				name: "interrupted",
				summary: "Stopped with Ctrl+C",
				run: async () => {
					noteRun({ interrupted: true });
				},
			}),
		),
		crash: entry(
			"Throws",
			defineCommand({
				name: "crash",
				summary: "Throws",
				run: async () => {
					throw new Error("secret at /home/me/app");
				},
			}),
		),
		telemetry: entry(
			"Telemetry settings",
			defineCommand({
				name: "telemetry",
				summary: "Telemetry settings",
				run: async () => {},
			}),
		),
	},
});

const terminal = {
	stdin: { isTTY: true },
	stdout: { isTTY: true, columns: 80 },
	stderr: { isTTY: true, columns: 80 },
	env: {},
};

const exitOf = async (
	rawArgs: string[],
	telemetry: CliTelemetry,
	interactive = false,
): Promise<number | "none"> => {
	try {
		await runCli(root, rawArgs, {
			telemetry,
			mode: interactive ? terminal : { env: {} },
		});
		return "none";
	} catch (thrown) {
		if (thrown instanceof ExitCalled) return thrown.code;
		throw thrown;
	}
};

describe("cli.command telemetry", () => {
	it("records the command with flag names only, never values or positionals", async () => {
		const telemetry = fakeTelemetry();
		expect(
			await exitOf(
				[
					"greet",
					"alice",
					"-p",
					"pnpm",
					"--cwd=/home/me/app",
					"--no-yes",
					"--config",
					"src/billing.ts",
				],
				telemetry,
			),
		).toBe(0);
		expect(telemetry.sent).toHaveLength(1);
		const [recorded] = telemetry.sent;
		if (recorded === undefined) {
			throw new Error("expected a recorded telemetry event");
		}
		const { properties, cwd } = recorded;
		expect(properties).toEqual({
			command: "greet",
			subcommand: null,
			flags: ["package-manager", "cwd", "yes", "config"],
			framework: null,
			database: null,
			redis: null,
			packageManager: null,
			agents: [],
			outcome: "success",
			errorCode: null,
			durationMs: expect.any(Number),
		});
		expect(cwd).toBe("/home/me/app");
		expect(JSON.stringify(properties)).not.toMatch(/alice|pnpm|billing|home/);
	});

	it("names the subcommand", async () => {
		const telemetry = fakeTelemetry();
		await exitOf(["clock", "advance", "--json"], telemetry);
		expect(telemetry.sent[0]?.properties).toMatchObject({
			command: "clock",
			subcommand: "advance",
			flags: ["json"],
		});
	});

	it("sends after the command's output and before the process exits", async () => {
		const telemetry = fakeTelemetry();
		await exitOf(["greet"], telemetry);
		expect(events).toEqual(["stdout:hello\n", "send", "exit:0"]);
	});

	it("sends after a failure's error document and exits with its code", async () => {
		const telemetry = fakeTelemetry();
		expect(await exitOf(["refuse", "--json"], telemetry)).toBe(1);
		expect(events.map((event) => event.split(":")[0])).toEqual([
			"send",
			"exit",
		]);
		expect(JSON.parse(stderr.join("").trim()).reason).toBe("production_app");
		expect(telemetry.sent[0]?.properties).toMatchObject({
			outcome: "failure",
			errorCode: "PRODUCTION_APP",
		});
	});

	it("keeps an unexpected error's message out of the event", async () => {
		const telemetry = fakeTelemetry();
		expect(await exitOf(["crash"], telemetry)).toBe(1);
		expect(telemetry.sent[0]?.properties).toMatchObject({
			outcome: "failure",
			errorCode: "INTERNAL_ERROR",
		});
		expect(JSON.stringify(telemetry.sent)).not.toContain("secret");
	});

	it("counts an aborted prompt as cancelled", async () => {
		const telemetry = fakeTelemetry();
		await exitOf(["abort"], telemetry);
		expect(telemetry.sent[0]?.properties).toMatchObject({
			outcome: "cancelled",
			errorCode: "CANCELED",
		});
	});

	it("counts a declined confirmation as cancelled and exits 0", async () => {
		const telemetry = fakeTelemetry();
		expect(await exitOf(["decline"], telemetry)).toBe(0);
		expect(telemetry.sent[0]?.properties).toMatchObject({
			outcome: "cancelled",
			errorCode: null,
		});
	});

	it("exits 1 when the command reports a failure, with what it detected", async () => {
		const telemetry = fakeTelemetry();
		expect(await exitOf(["checks"], telemetry)).toBe(1);
		expect(telemetry.sent[0]?.properties).toMatchObject({
			outcome: "failure",
			database: "mysql",
			redis: "upstash",
		});
	});

	it("starts each run without the previous run's notes", async () => {
		const telemetry = fakeTelemetry();
		await exitOf(["checks"], telemetry);
		await exitOf(["greet"], telemetry);
		expect(telemetry.sent[1]?.properties).toMatchObject({
			outcome: "success",
			database: null,
		});
	});

	it("records nothing for an unknown command, --help or --version", async () => {
		const telemetry = fakeTelemetry();
		await exitOf(["nope"], telemetry);
		await exitOf(["greet", "--help"], telemetry);
		await exitOf(["--version"], telemetry);
		expect(telemetry.sent).toEqual([]);
	});

	it("sends nothing after an interrupt and still exits 0", async () => {
		const telemetry = fakeTelemetry();
		expect(await exitOf(["interrupted"], telemetry)).toBe(0);
		expect(telemetry.sent).toEqual([]);
	});

	it("records a rejected unknown flag without naming it", async () => {
		const telemetry = fakeTelemetry();
		expect(await exitOf(["greet", "--json", "--token=abc"], telemetry)).toBe(2);
		expect(telemetry.sent[0]?.properties).toMatchObject({
			flags: [],
			outcome: "failure",
			errorCode: "UNKNOWN_OPTION",
		});
	});
});

describe("first-run notice", () => {
	const notice = (): string => stderr.join("").replace(/\s*\n\s*/g, " ");

	it("prints once on stderr, then marks it shown", async () => {
		const telemetry = fakeTelemetry({ notice: true });
		await exitOf(["greet"], telemetry, true);
		expect(notice()).toContain(
			"Senly collects anonymous usage data: commands, flags, package manager, framework, database and runtime.",
		);
		expect(notice()).toContain(
			"Customer and payment data are never collected.",
		);
		expect(notice()).toContain("npx @senly/cli telemetry disable");
		expect(notice()).toContain("SENLY_TELEMETRY=0");
		expect(notice()).toContain("https://beta.senly.dev/docs/telemetry");
		expect(events.join("")).not.toContain("telemetry");
		expect(telemetry.marked).toBe(1);
		expect(telemetry.sent).toEqual([]);

		stderr = [];
		await exitOf(["greet"], telemetry, true);
		expect(notice()).toBe("");
		expect(telemetry.marked).toBe(1);
		expect(telemetry.sent).toHaveLength(1);
	});

	it("stays out of --json runs and is not marked shown", async () => {
		const telemetry = fakeTelemetry({ notice: true });
		await exitOf(["greet", "--json"], telemetry);
		expect(notice()).toBe("");
		expect(telemetry.marked).toBe(0);
	});

	it("sends nothing from a --json run until the notice has been shown", async () => {
		const telemetry = fakeTelemetry({ notice: true });
		await exitOf(["greet", "--json"], telemetry);
		expect(telemetry.sent).toEqual([]);
	});

	it("sends nothing from the telemetry command until the notice has been shown", async () => {
		const telemetry = fakeTelemetry({ notice: true });
		await exitOf(["telemetry"], telemetry);
		expect(notice()).toBe("");
		expect(telemetry.marked).toBe(0);
		expect(telemetry.sent).toEqual([]);
	});

	it("sends nothing from a run with an unknown flag until the notice has been shown", async () => {
		const telemetry = fakeTelemetry({ notice: true });
		expect(await exitOf(["greet", "--token=abc"], telemetry)).toBe(2);
		expect(await exitOf(["greet", "--json", "--token=abc"], telemetry)).toBe(2);
		expect(telemetry.sent).toEqual([]);
	});

	it("sends from a --json run once the notice has been shown", async () => {
		const telemetry = fakeTelemetry({ notice: true });
		await exitOf(["greet"], telemetry);
		await exitOf(["greet", "--json"], telemetry);
		expect(telemetry.sent).toHaveLength(1);
	});

	it("is not printed when telemetry says not to", async () => {
		const telemetry = fakeTelemetry({ notice: false });
		await exitOf(["greet"], telemetry);
		expect(notice()).toBe("");
	});
});
