import { describe, expect, it } from "vitest";

import { detectAgent, detectMode, type ModeInput } from "../../src/core/mode";

const terminal = { isTTY: true, columns: 100 };

const modeOf = (input: Partial<ModeInput> = {}) =>
	detectMode({
		json: false,
		nonInteractive: false,
		color: true,
		debug: false,
		env: { TERM: "xterm-256color" },
		stdin: terminal,
		stdout: terminal,
		stderr: terminal,
		...input,
	});

describe("detectMode interactive", () => {
	it("is interactive when stdin and stderr are terminals", () => {
		expect(modeOf()).toMatchObject({ interactive: true, reason: null });
	});

	it("stays interactive when only stdout is piped", () => {
		expect(modeOf({ stdout: { isTTY: false } })).toMatchObject({
			interactive: true,
		});
	});

	it.each([
		["--non-interactive", { nonInteractive: true }, "flag"],
		["--json", { json: true }, "json"],
		["CI", { env: { CI: "true" } }, "ci"],
		["a coding agent", { env: { CLAUDECODE: "1" } }, "agent"],
		["stdin used as input", { stdinInput: true }, "stdin-input"],
		["stdin not a terminal", { stdin: { isTTY: false } }, "no-terminal"],
		["stderr not a terminal", { stderr: { isTTY: false } }, "no-terminal"],
	] as const)("is not interactive with %s", (_name, input, reason) => {
		expect(modeOf(input)).toMatchObject({
			interactive: false,
			reason,
			stderr: { animate: false },
		});
	});

	it("ignores CI=0 and CI=false", () => {
		expect(modeOf({ env: { CI: "0" } }).interactive).toBe(true);
		expect(modeOf({ env: { CI: "false" } }).interactive).toBe(true);
		expect(modeOf({ env: { CI: "" } }).interactive).toBe(true);
	});

	it("reports the first reason in order: flag, json, ci, agent", () => {
		expect(
			modeOf({
				nonInteractive: true,
				json: true,
				env: { CI: "1", CURSOR_AGENT: "1" },
			}).reason,
		).toBe("flag");
		expect(modeOf({ json: true, env: { CI: "1" } }).reason).toBe("json");
		expect(modeOf({ env: { CI: "1", CURSOR_AGENT: "1" } }).reason).toBe("ci");
	});
});

describe("detectAgent", () => {
	it("names the agent variable that is set", () => {
		expect(detectAgent({ CODEX_SANDBOX: "seatbelt" })).toBe("CODEX_SANDBOX");
		expect(detectAgent({ GEMINI_CLI: "1" })).toBe("GEMINI_CLI");
		expect(detectAgent({})).toBeNull();
		expect(detectAgent({ AI_AGENT: "0" })).toBeNull();
	});
});

describe("detectMode presentation", () => {
	it("decides color per stream", () => {
		const mode = modeOf({ stdout: { isTTY: false } });
		expect(mode.stdout.color).toBe(false);
		expect(mode.stderr.color).toBe(true);
		expect(mode.err.red("x")).toContain("\u001b[31m");
		expect(mode.out.red("x")).toBe("x");
	});

	it("turns color off for --no-color, NO_COLOR and TERM=dumb, and forces it with FORCE_COLOR", () => {
		expect(modeOf({ color: false }).stderr.color).toBe(false);
		expect(modeOf({ env: { NO_COLOR: "1" } }).stderr).toMatchObject({
			color: false,
			animate: true,
		});
		expect(modeOf({ env: { TERM: "dumb" } }).stderr.color).toBe(false);
		expect(
			modeOf({ env: { FORCE_COLOR: "1" }, stdout: { isTTY: false } }).stdout
				.color,
		).toBe(true);
		expect(modeOf({ env: { FORCE_COLOR: "0" } }).stderr.color).toBe(false);
	});

	it("uses one glyph set with plain fallbacks on a dumb terminal", () => {
		expect(modeOf().glyphs).toEqual({
			ok: "✓",
			warn: "!",
			error: "✗",
			ask: "?",
		});
		expect(modeOf({ env: { TERM: "dumb" } }).glyphs).toEqual({
			ok: "+",
			warn: "!",
			error: "x",
			ask: "?",
		});
	});

	it("falls back to 80 columns", () => {
		expect(modeOf({ stderr: { isTTY: true } }).stderr.columns).toBe(80);
		expect(modeOf().stderr.columns).toBe(100);
	});
});
