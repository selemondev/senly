import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useNpxRunner } from "../npx-runner";
import { type CliRun, runMain } from "../support/cli";

let configHome: string;

beforeEach(async () => {
	configHome = await mkdtemp(join(tmpdir(), "senly-telemetry-cmd-"));
});

useNpxRunner();

beforeEach(() => {
	vi.stubEnv("XDG_CONFIG_HOME", configHome);
	vi.stubEnv("DO_NOT_TRACK", "");
	vi.stubEnv("SENLY_TELEMETRY", "");
	vi.stubEnv("SENLY_TELEMETRY_ID", "");
	vi.stubEnv("SENLY_TELEMETRY_ENDPOINT", "");
});

afterEach(async () => {
	vi.restoreAllMocks();
	await rm(configHome, { recursive: true, force: true });
});

const run = (...args: string[]): Promise<CliRun> =>
	runMain(["telemetry", ...args], {
		env: { XDG_CONFIG_HOME: configHome, DO_NOT_TRACK: "", SENLY_TELEMETRY: "" },
	});

interface TelemetryStatus {
	enabled: boolean;
	reason: string;
	anonymousId: string | null;
	endpoint: string;
}

const status = async (): Promise<TelemetryStatus> => {
	const result = await run("status", "--json");
	expect(result.code).toBe(0);
	return JSON.parse(result.stdout).telemetry;
};

describe("telemetry", () => {
	it("prints status as JSON without creating an anonymous id", async () => {
		expect(await status()).toEqual({
			enabled: false,
			reason: "test-environment",
			anonymousId: null,
			endpoint: "https://telemetry.senly.dev",
		});
		await expect(
			readFile(join(configHome, "senly", "telemetry.json"), "utf8"),
		).rejects.toThrow();
	});

	it("disable stores the choice, and status reports it", async () => {
		const result = await run("disable", "--json");
		expect(result.code).toBe(0);
		expect(JSON.parse(result.stdout)).toEqual({
			telemetry: { enabled: false, reason: "user-disabled" },
			outcome: "updated",
		});
		const settings = JSON.parse(
			await readFile(join(configHome, "senly", "telemetry.json"), "utf8"),
		);
		expect(settings.enabled).toBe(false);
		expect(await status()).toMatchObject({
			enabled: false,
			reason: "user-disabled",
		});
	});

	it("reports unchanged when the setting is already stored", async () => {
		await run("disable");
		const result = await run("disable", "--json");
		expect(JSON.parse(result.stdout).outcome).toBe("unchanged");
	});

	it("enable clears a stored opt-out", async () => {
		await run("disable");
		expect((await run("enable")).code).toBe(0);
		expect(await status()).toMatchObject({ reason: "test-environment" });
	});

	it("status prints the table on stdout and what decided it on stderr", async () => {
		const result = await runMain(["telemetry", "status"], {
			env: { XDG_CONFIG_HOME: configHome, SENLY_TELEMETRY: "0" },
		});
		expect(result.code).toBe(0);
		expect(result.stderr).toContain("Telemetry is off");
		expect(result.stderr).toContain("a test runner is running");
		expect(result.stdout).toContain("anonymous id");
		expect(result.stdout).toContain("endpoint");
		expect(result.stdout).not.toContain("Telemetry is off");
	});

	it("enable and disable print the state on stderr and nothing on stdout", async () => {
		const result = await run("disable");
		expect(result.code).toBe(0);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("Telemetry is off.");
	});

	it("warns when the environment overrides enable", async () => {
		const result = await runMain(["telemetry", "enable", "--json"], {
			env: { XDG_CONFIG_HOME: configHome, DO_NOT_TRACK: "1" },
		});
		expect(result.code).toBe(0);
		const document = JSON.parse(result.stdout);
		expect(document.telemetry.enabled).toBe(false);
		expect(document.warnings[0].reason).toBe("telemetry_overridden");
	});

	it("fails with settings_not_saved when the settings file can't be written", async () => {
		await mkdir(join(configHome, "senly"), { recursive: true });
		await mkdir(join(configHome, "senly", "telemetry.json"));
		await writeFile(join(configHome, "senly", "keep"), "");
		const result = await run("disable", "--json");
		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		const error = JSON.parse(result.stderr.trim());
		expect(error).toMatchObject({
			status: "error",
			reason: "settings_not_saved",
			data: { enabled: false },
		});
		expect(error.next[0].command).toBe("export SENLY_TELEMETRY=0");
	});

	it("prints help for the group and exits 0", async () => {
		const result = await run();
		expect(result.code).toBe(0);
		expect(result.stderr + result.stdout).toContain("status");
	});

	it("rejects an unknown option with exit 2 and no stdout", async () => {
		const result = await run("status", "--jsno");
		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("--jsno");
	});
});
