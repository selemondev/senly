import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { main, runCli } from "../../src/main";
import { useNpxRunner } from "../npx-runner";

class ExitCalled extends Error {
	constructor(readonly code: number) {
		super(`process.exit(${code})`);
	}
}

let configHome: string;
let stdout: string[];

beforeEach(async () => {
	configHome = await mkdtemp(join(tmpdir(), "senly-telemetry-cmd-"));
	stdout = [];
	vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
		stdout.push(String(chunk));
		return true;
	});
	vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	vi.spyOn(process, "exit").mockImplementation((code) => {
		throw new ExitCalled(Number(code));
	});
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

const run = async (...args: string[]): Promise<number> => {
	stdout = [];
	try {
		await runCli(main, ["telemetry", ...args]);
	} catch (error) {
		if (error instanceof ExitCalled) return error.code;
		throw error;
	}
	return -1;
};

const status = async (): Promise<Record<string, unknown>> => {
	expect(await run("status", "--json")).toBe(0);
	return JSON.parse(stdout.join("")).data;
};

describe("telemetry", () => {
	it("prints status as JSON without creating an anonymous id", async () => {
		expect(await status()).toEqual({
			enabled: false,
			reason: "test-environment",
			anonymousId: null,
			endpoint: "https://telemetry.senly.app",
		});
		await expect(
			readFile(join(configHome, "senly", "telemetry.json"), "utf8"),
		).rejects.toThrow();
	});

	it("disable stores the choice, and status reports it", async () => {
		expect(await run("disable")).toBe(0);
		const settings = JSON.parse(
			await readFile(join(configHome, "senly", "telemetry.json"), "utf8"),
		);
		expect(settings.enabled).toBe(false);
		expect(await status()).toMatchObject({
			enabled: false,
			reason: "user-disabled",
		});
	});

	it("enable clears a stored opt-out", async () => {
		await run("disable");
		expect(await run("enable")).toBe(0);
		expect(await status()).toMatchObject({ reason: "test-environment" });
	});

	it("status says what decided it in plain text", async () => {
		vi.stubEnv("SENLY_TELEMETRY", "0");
		expect(await run("status")).toBe(0);
		const text = stdout.join("");
		expect(text).toContain("Telemetry is off");
		expect(text).toContain("SENLY_TELEMETRY");
	});
});
