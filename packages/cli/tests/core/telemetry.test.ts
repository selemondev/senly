import type { CliCommandProperties } from "@senly/telemetry";
import { defineCommand } from "citty";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CliError } from "../../src/core/errors";
import { sharedArgs } from "../../src/core/flags";
import { type CliTelemetry, noteRun } from "../../src/core/telemetry";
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

const fakeTelemetry = (
	opts: { notice?: boolean } = {},
): CliTelemetry & {
	sent: { properties: CliCommandProperties; cwd: string | undefined }[];
	marked: number;
} => {
	let notice = opts.notice ?? false;
	const fake = {
		sent: [] as { properties: CliCommandProperties; cwd: string | undefined }[],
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

const root = defineCommand({
	meta: { name: "npx @senly/cli", description: "root" },
	subCommands: {
		greet: defineCommand({
			meta: { name: "greet", description: "Prints a line" },
			args: {
				...sharedArgs,
				"package-manager": { type: "string", alias: "p" },
				name: { type: "positional", required: false },
			},
			run: () => {
				process.stdout.write("hello\n");
			},
		}),
		clock: defineCommand({
			meta: { name: "clock", description: "Clocks" },
			subCommands: {
				advance: defineCommand({
					meta: { name: "advance", description: "Advances" },
					args: { ...sharedArgs },
					run: () => {},
				}),
			},
		}),
		refuse: defineCommand({
			meta: { name: "refuse", description: "Refuses" },
			args: { ...sharedArgs },
			run: () => {
				throw new CliError({
					code: "UNSAFE",
					message: "m",
					why: "w",
					fix: "f",
					exit: 3,
					agent: { retry: "none", needs_customer: false, instruction: "Stop." },
				});
			},
		}),
		abort: defineCommand({
			meta: { name: "abort", description: "User aborts a prompt" },
			run: () => {
				throw new CliError({
					code: "CANCELLED",
					message: "Setup cancelled",
					why: "w",
					fix: "f",
					exit: 3,
				});
			},
		}),
		decline: defineCommand({
			meta: { name: "decline", description: "User answers no" },
			run: () => {
				noteRun({ outcome: "cancelled" });
			},
		}),
		checks: defineCommand({
			meta: { name: "checks", description: "Reports a failed check" },
			run: () => {
				noteRun({ outcome: "failure", database: "mysql", redis: "upstash" });
			},
		}),
		interrupted: defineCommand({
			meta: { name: "interrupted", description: "Stopped with Ctrl+C" },
			run: () => {
				noteRun({ interrupted: true });
			},
		}),
		crash: defineCommand({
			meta: { name: "crash", description: "Throws" },
			run: () => {
				throw new Error("secret at /home/me/app");
			},
		}),
		telemetry: defineCommand({
			meta: { name: "telemetry", description: "Telemetry settings" },
			args: { ...sharedArgs },
			run: () => {},
		}),
	},
});

const exitOf = async (
	rawArgs: string[],
	telemetry: CliTelemetry,
): Promise<number | "none"> => {
	try {
		await runCli(root, rawArgs, { telemetry });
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
		const [{ properties, cwd }] = telemetry.sent as [
			(typeof telemetry.sent)[number],
		];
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
		expect(await exitOf(["refuse", "--json"], telemetry)).toBe(3);
		expect(events.map((event) => event.split(":")[0])).toEqual([
			"stdout",
			"send",
			"exit",
		]);
		expect(telemetry.sent[0]?.properties).toMatchObject({
			outcome: "failure",
			errorCode: "UNSAFE",
		});
	});

	it("keeps an unexpected error's message out of the event", async () => {
		const telemetry = fakeTelemetry();
		expect(await exitOf(["crash"], telemetry)).toBe(1);
		expect(telemetry.sent[0]?.properties).toMatchObject({
			outcome: "failure",
			errorCode: "UNEXPECTED",
		});
		expect(JSON.stringify(telemetry.sent)).not.toContain("secret");
	});

	it("counts an aborted prompt as cancelled", async () => {
		const telemetry = fakeTelemetry();
		await exitOf(["abort"], telemetry);
		expect(telemetry.sent[0]?.properties).toMatchObject({
			outcome: "cancelled",
			errorCode: "CANCELLED",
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
			flags: ["json"],
			outcome: "failure",
			errorCode: "UNKNOWN_FLAG",
		});
	});
});

describe("first-run notice", () => {
	const notice = (): string => stderr.join("");

	it("prints once on stderr, then marks it shown", async () => {
		const telemetry = fakeTelemetry({ notice: true });
		await exitOf(["greet"], telemetry);
		expect(notice()).toContain(
			"Senly collects anonymous usage data: commands, flags, package manager, framework, database and runtime.",
		);
		expect(notice()).toContain(
			"Customer and payment data are never collected.",
		);
		expect(notice()).toContain("npx @senly/cli telemetry disable");
		expect(notice()).toContain("SENLY_TELEMETRY=0");
		expect(notice()).toContain("https://senly.app/docs/telemetry");
		expect(events.join("")).not.toContain("telemetry");
		expect(telemetry.marked).toBe(1);
		expect(telemetry.sent).toEqual([]);

		stderr = [];
		await exitOf(["greet"], telemetry);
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
