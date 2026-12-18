import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_VERSION } from "@senly/core";
import { expect, it } from "vitest";

import { detectMode } from "../../src/core/mode";
import { projectActions } from "../../src/core/ui/launcher";
import { firstWelcome, welcomePanel } from "../../src/core/welcome";
import { fakePrompts, runMain } from "../support/cli";

const terminal = (columns: number, env: NodeJS.ProcessEnv = {}) =>
	detectMode({
		env,
		stdin: { isTTY: true },
		stdout: { isTTY: true, columns },
		stderr: { isTTY: true, columns },
		json: false,
		nonInteractive: false,
		color: false,
		debug: false,
	});

it("shows the first interactive welcome once even after an agent run", async () => {
	const dir = await mkdtemp(join(tmpdir(), "senly-welcome-"));
	try {
		const env = { XDG_STATE_HOME: dir, LOCALAPPDATA: dir };
		expect(
			await firstWelcome(terminal(80, { CI: "1" }), dir, env),
		).toBeUndefined();
		const panel = await firstWelcome(terminal(80), dir, env, "pnpm");
		expect(panel).toContain(DEFAULT_VERSION);
		expect(panel).toContain("pnpm");
		expect(panel).toContain("https://beta.senly.dev/docs/cli");
		expect(panel).toMatch(/⣿.*Senly CLI/);
		expect(await firstWelcome(terminal(80), dir, env)).toBeUndefined();
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

it("keeps the logo and metadata readable on a narrow monochrome terminal", () => {
	const panel = welcomePanel(terminal(32), DEFAULT_VERSION, "bun");
	expect(panel).toContain("Senly CLI");
	expect(panel).toContain(DEFAULT_VERSION);
	expect(panel).not.toContain("\x1b");
	expect(panel.split("\n").every((line) => line.length <= 32)).toBe(true);
});

it("offers command discovery in a terminal and keeps redirected help noninteractive", async () => {
	const { prompts, asked } = fakePrompts(["help"]);
	const result = await runMain([], {
		terminal: true,
		prompts,
		env: { TERM: "xterm" },
	});
	expect(result.code).toBe(0);
	expect(result.stdout).toContain("Global Options");
	expect(result.stdout).toContain("https://beta.senly.dev/docs/cli");
	expect((await runMain([], { prompts })).stdout).toContain("Global Options");
	expect(asked).toHaveLength(1);
});

it("recommends setup or diagnostics without executing the billing file", async () => {
	const dir = await mkdtemp(join(tmpdir(), "senly-launch-"));
	try {
		const first = async () =>
			(await projectActions(dir, undefined, {})).options[0]?.label;
		expect(await first()).toContain("Create");
		await writeFile(join(dir, "package.json"), "{}");
		expect(await first()).toContain("Add Senly");
		await writeFile(
			join(dir, "billing.ts"),
			'throw new Error("must not load")',
		);
		expect(await first()).toBe("Finish setup");
		await writeFile(
			join(dir, ".env"),
			"SENLY_SECRET=hidden-value\nDATABASE_URL=postgres://example\n",
		);
		expect(await first()).toBe("Check project health");
		const { prompts, asked } = fakePrompts(["agents", "list"]);
		const result = await runMain(["--cwd", dir, "--no-color"], {
			terminal: true,
			prompts,
			env: { TERM: "xterm", DATABASE_URL: undefined, SENLY_SECRET: undefined },
		});
		expect(result.code).toBe(0);
		expect(asked).toHaveLength(2);
		expect(result.stderr).toContain(dir);
		expect(result.stderr + result.stdout).not.toContain("hidden-value");
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

it("opens help without running the selected action and validates flags before prompting", async () => {
	for (const [group, choice, command] of [
		["providers", "account", "accept-account"],
		["help", "migrate", "migrate"],
	] as const) {
		const { prompts, asked } = fakePrompts([choice]);
		const options = { prompts, terminal: true, env: { TERM: "xterm" } };
		expect((await runMain([group, "--bogus"], options)).code).toBe(2);
		expect(asked).toHaveLength(0);
		const result = await runMain([group], options);
		expect(result.code).toBe(0);
		expect(result.stdout).toContain(command);
		expect(asked).toHaveLength(1);
	}
});
