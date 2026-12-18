import type { AgentGuidance } from "@senly/core/errors";
import { describe, expect, it } from "vitest";

import { CLI_ERROR_AGENT } from "../../src/core/error-agents";
import {
	CLASS_EXIT,
	CliError,
	canceled,
	errorDocument,
	EXIT,
	nextStep,
	REASON_CLASS,
	renderError,
	splitCommand,
	toCliError,
} from "../../src/core/errors";
import { detectMode } from "../../src/core/mode";
import { quote } from "../../src/core/runner";

const RETRIES = [
	"same_request",
	"new_attempt",
	"new_request",
	"after_wait",
	"none",
];
const BANNED = /customer to|ask the|tell the|check their/i;

const expectCompleteAgent = (agent: AgentGuidance, reason: string) => {
	expect(RETRIES, reason).toContain(agent.retry);
	expect(agent.needs_customer, reason).toBe(false);
	expect(agent.instruction, reason).toMatch(/^[A-Z].*\.$/);
	expect(agent.instruction, reason).not.toMatch(/\b(you|your|we|our)\b/i);
	expect(agent.instruction, reason).not.toMatch(BANNED);
	if (agent.retry === "after_wait") {
		expect(agent.wait_seconds, reason).toBeGreaterThan(0);
		expect(Number.isInteger(agent.wait_seconds), reason).toBe(true);
	} else {
		expect(agent, reason).not.toHaveProperty("wait_seconds");
	}
};

const plainMode = (json = false) =>
	detectMode({
		json,
		nonInteractive: false,
		color: false,
		debug: false,
		env: {},
		stdin: {},
		stdout: {},
		stderr: {},
	});

describe("CLI error agent blocks", () => {
	it("gives every reason a complete agent block and one error class", () => {
		const entries = Object.entries(CLI_ERROR_AGENT);
		expect(entries.length).toBeGreaterThan(60);
		for (const [reason, agent] of entries) expectCompleteAgent(agent, reason);
		expect(Object.keys(REASON_CLASS).toSorted()).toEqual(
			Object.keys(CLI_ERROR_AGENT).toSorted(),
		);
	});

	it("names reasons in lower_snake_case", () => {
		for (const reason of Object.keys(CLI_ERROR_AGENT)) {
			expect(reason).toMatch(/^[a-z]+(_[a-z]+)*$/);
		}
	});

	it("tells an agent to rerun with --yes when confirmation is missing", () => {
		expect(CLI_ERROR_AGENT.confirmation_required).toEqual({
			retry: "none",
			needs_customer: false,
			instruction: "Run the same command again with --yes.",
		});
	});

	it("names DATABASE_URL when no database is configured", () => {
		expect(CLI_ERROR_AGENT.database_missing.retry).toBe("none");
		expect(CLI_ERROR_AGENT.database_missing.instruction).toContain(
			"DATABASE_URL",
		);
	});

	it("waits before retrying while the tunnel connects", () => {
		expect(CLI_ERROR_AGENT.tunnel_connecting).toMatchObject({
			retry: "after_wait",
			wait_seconds: 5,
		});
	});

	it("takes the agent block for its reason", () => {
		const error = new CliError({
			reason: "confirmation_required",
			message: "m",
		});
		expect(error.agent).toBe(CLI_ERROR_AGENT.confirmation_required);
	});

	it("keeps an agent block passed in", () => {
		const agent: AgentGuidance = {
			retry: "after_wait",
			wait_seconds: 60,
			needs_customer: false,
			instruction: "Wait 60 seconds, then send the same request again.",
		};
		const error = new CliError({ reason: "api_error", message: "m", agent });
		expect(error.agent).toBe(agent);
	});
});

describe("secrets in error text", () => {
	const driver =
		"connect ECONNREFUSED postgres://app:s3cret@db.example.com:5432/app, signed with whsec_AbC123xyz+/=";

	it("removes passwords and webhook secrets from the message, cause and rows", () => {
		const error = new CliError({
			reason: "database_unreachable",
			message: `Couldn't reach ${driver}`,
			why: driver,
			rows: [["Cause", driver]],
		});
		const text = JSON.stringify([error.message, error.why, error.rows]);
		expect(text).not.toContain("s3cret");
		expect(text).not.toContain("AbC123xyz");
		expect(text).toContain("postgres://app@db.example.com:5432/app");
	});

	it("removes them from an unexpected error's cause", () => {
		const error = toCliError(new Error(driver));
		expect(error.reason).toBe("internal_error");
		expect(error.why).not.toContain("s3cret");
		expect(error.why).not.toContain("AbC123xyz");
	});
});

describe("exit codes", () => {
	it("defines 0, 1, 2 and the signal codes 129, 130 and 143, and no exit 3", () => {
		expect(EXIT).toEqual({
			ok: 0,
			failure: 1,
			usage: 2,
			hangup: 129,
			canceled: 130,
			terminated: 143,
		});
		expect(Object.values(CLASS_EXIT).toSorted()).not.toContain(3);
	});

	it("sets each error's exit code from its class", () => {
		const exit = (reason: keyof typeof REASON_CLASS): number =>
			new CliError({ reason, message: "m" }).exit;
		expect(exit("unknown_option")).toBe(2);
		expect(exit("confirmation_required")).toBe(2);
		expect(exit("missing_input")).toBe(2);
		expect(exit("config_not_found")).toBe(1);
		expect(exit("app_unreachable")).toBe(1);
		expect(exit("timeout")).toBe(1);
		expect(exit("checks_failed")).toBe(1);
		expect(exit("internal_error")).toBe(1);
		expect(exit("canceled")).toBe(130);
		expect(exit("terminated")).toBe(143);
		expect(exit("hangup")).toBe(129);
	});

	it("wraps an unexpected error as internal_error", () => {
		const error = toCliError(new Error("kaboom"));
		expect(error).toMatchObject({
			reason: "internal_error",
			why: "kaboom",
			exit: 1,
		});
		expect(toCliError(error)).toBe(error);
		expect(toCliError("text").why).toBe("text");
	});

	it("builds a canceled error", () => {
		expect(canceled()).toMatchObject({
			reason: "canceled",
			message: "Canceled. Nothing was changed.",
			exit: 130,
		});
	});
});

describe("errorDocument", () => {
	it("marks usage and missing input as action_required and the rest as error", () => {
		expect(
			errorDocument(new CliError({ reason: "unknown_option", message: "m" }))
				.status,
		).toBe("action_required");
		expect(
			errorDocument(new CliError({ reason: "missing_input", message: "m" }))
				.status,
		).toBe("action_required");
		expect(
			errorDocument(new CliError({ reason: "api_error", message: "m" })).status,
		).toBe("error");
	});

	it("carries the reason, message, next, data and agent block", () => {
		const error = new CliError({
			reason: "confirmation_required",
			message: "Can't migrate without confirmation in non-interactive mode.",
			fix: { text: "Run:", command: "npx @senly/cli migrate --yes" },
			data: { effects: [{ table: "plans" }] },
		});
		expect(errorDocument(error)).toEqual({
			status: "action_required",
			reason: "confirmation_required",
			message: "Can't migrate without confirmation in non-interactive mode.",
			next: [
				{
					command: "npx @senly/cli migrate --yes",
					argv: ["npx", "@senly/cli", "migrate", "--yes"],
					when: "Run:",
				},
			],
			data: { effects: [{ table: "plans" }] },
			retryable: false,
			agent: CLI_ERROR_AGENT.confirmation_required,
		});
	});

	it("adds retryAfter for a waiting error", () => {
		const doc = errorDocument(
			new CliError({ reason: "tunnel_connecting", message: "m" }),
		);
		expect(doc).toMatchObject({ retryable: true, retryAfter: 5 });
	});
});

describe("renderError", () => {
	const error = new CliError({
		reason: "config_not_found",
		message: "Couldn't find a billing file in /app.",
		rows: [["Looked for", "src/billing.ts"]],
		fix: { text: "Create one with:", command: "npx @senly/cli init" },
	});

	it("renders the json document on one line", () => {
		const text = renderError(error, plainMode(true));
		expect(text.endsWith("\n")).toBe(true);
		expect(text.trimEnd().split("\n")).toHaveLength(1);
		expect(JSON.parse(text)).toMatchObject({
			status: "error",
			reason: "config_not_found",
		});
	});

	it("renders headline, detail rows, a blank line, then the fix command on its own line", () => {
		expect(renderError(error, plainMode())).toBe(
			[
				"✗ Couldn't find a billing file in /app.",
				"  Looked for      src/billing.ts",
				"",
				"Create one with:",
				"    npx @senly/cli init",
				"",
			].join("\n"),
		);
	});

	it("keeps the agent instruction out of human output", () => {
		expect(renderError(error, plainMode())).not.toContain(
			CLI_ERROR_AGENT.config_not_found.instruction,
		);
	});

	it("indents the lines of a multi-line cause", () => {
		const multi = new CliError({
			reason: "invalid_config",
			message: "src/billing.ts:3:1 Unexpected token.",
			why: "first\nsecond",
		});
		expect(renderError(multi, plainMode())).toBe(
			"✗ src/billing.ts:3:1 Unexpected token.\n  first\n  second\n",
		);
	});
});

describe("splitCommand and nextStep", () => {
	it("round-trips generated path arguments without losing the next flag", () => {
		let seed = 0x5e11;
		const alphabet = [
			"a",
			" ",
			"'",
			"\\",
			'"',
			"店",
			"🧪",
			"-",
			"/",
			"&",
			"\t",
		];
		for (let i = 0; i < 512; i++) {
			let path = "";
			for (let n = 0; n < i % 31; n++) {
				seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
				path += alphabet[seed % alphabet.length];
			}
			for (const platform of ["linux", "win32"] as const) {
				const step = nextStep(
					"Preview",
					"init --cwd " + quote(path, platform) + " --dry-run",
				);
				expect(step.argv).toEqual(["init", "--cwd", path, "--dry-run"]);
			}
		}
	});

	it("splits on spaces and keeps quoted words whole", () => {
		expect(splitCommand("npx @senly/cli trigger 'a b' \"c d\" ''")).toEqual([
			"npx",
			"@senly/cli",
			"trigger",
			"a b",
			"c d",
			"",
		]);
	});

	it("builds a next step with its argv", () => {
		expect(nextStep("Check it", "npx @senly/cli doctor")).toEqual({
			command: "npx @senly/cli doctor",
			argv: ["npx", "@senly/cli", "doctor"],
			when: "Check it",
		});
	});
});
