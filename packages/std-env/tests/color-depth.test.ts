import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { getColorDepth } from "../src/color-depth.js";

const COLOR_ENV_KEYS = [
	"FORCE_COLOR",
	"NODE_DISABLE_COLORS",
	"NO_COLOR",
	"TERM",
	"TMUX",
	"TF_BUILD",
	"AGENT_NAME",
	"CI",
	"APPVEYOR",
	"BUILDKITE",
	"CIRCLECI",
	"DRONE",
	"GITEA_ACTIONS",
	"GITHUB_ACTIONS",
	"GITLAB_CI",
	"TRAVIS",
	"CI_NAME",
	"TEAMCITY_VERSION",
	"TERM_PROGRAM",
	"TERM_PROGRAM_VERSION",
	"COLORTERM",
] as const;

const originalColorEnvironment = new Map(
	COLOR_ENV_KEYS.map((key) => [key, process.env[key]]),
);

beforeEach(() => {
	for (const key of COLOR_ENV_KEYS) delete process.env[key];
});

afterEach(() => {
	for (const [key, value] of originalColorEnvironment) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

describe("getColorDepth", () => {
	it("gives FORCE_COLOR precedence over color disabling variables", () => {
		process.env.NO_COLOR = "1";
		process.env.FORCE_COLOR = "3";

		expect(getColorDepth()).toBe(24);
	});

	it("disables colors for explicit opt-out and dumb terminals", () => {
		process.env.NO_COLOR = "1";
		expect(getColorDepth()).toBe(1);

		delete process.env.NO_COLOR;
		process.env.TERM = "dumb";
		expect(getColorDepth()).toBe(1);
	});

	it("detects CI color capabilities", () => {
		process.env.CI = "1";
		process.env.GITHUB_ACTIONS = "1";
		expect(getColorDepth()).toBe(24);

		delete process.env.GITHUB_ACTIONS;
		process.env.CI_NAME = "codeship";
		expect(getColorDepth()).toBe(8);
	});

	it("detects terminal color capabilities", () => {
		process.env.TERM = "xterm-256color";
		expect(getColorDepth()).toBe(8);

		process.env.COLORTERM = "truecolor";
		expect(getColorDepth()).toBe(24);
	});
});
