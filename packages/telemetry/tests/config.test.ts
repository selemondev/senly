import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
	DEFAULT_TELEMETRY_ENDPOINT,
	type TelemetryDecision,
	resolveTelemetryConfig,
} from "../src/config.js";
import { updateTelemetrySettings } from "../src/store.js";
import { useCleanTelemetryEnv } from "./support.js";

const env = useCleanTelemetryEnv();

type Row = {
	name: string;
	env?: Record<string, string>;
	option?: boolean;
	stored?: boolean;
	enabled: boolean;
	reason: TelemetryDecision;
};

const table: Row[] = [
	{ name: "nothing set", enabled: true, reason: "default" },
	{
		name: "DO_NOT_TRACK=1",
		env: { DO_NOT_TRACK: "1" },
		enabled: false,
		reason: "do-not-track",
	},
	{
		name: "DO_NOT_TRACK=true",
		env: { DO_NOT_TRACK: "true" },
		enabled: false,
		reason: "do-not-track",
	},
	{
		name: "DO_NOT_TRACK beats SENLY_TELEMETRY=1",
		env: { DO_NOT_TRACK: "1", SENLY_TELEMETRY: "1" },
		enabled: false,
		reason: "do-not-track",
	},
	{
		name: "DO_NOT_TRACK=0",
		env: { DO_NOT_TRACK: "0" },
		enabled: true,
		reason: "default",
	},
	{
		name: "SENLY_TELEMETRY=0",
		env: { SENLY_TELEMETRY: "0" },
		enabled: false,
		reason: "env-disabled",
	},
	{
		name: "SENLY_TELEMETRY=false",
		env: { SENLY_TELEMETRY: "false" },
		enabled: false,
		reason: "env-disabled",
	},
	{
		name: "SENLY_TELEMETRY=OFF",
		env: { SENLY_TELEMETRY: "OFF" },
		enabled: false,
		reason: "env-disabled",
	},
	{
		name: "SENLY_TELEMETRY=0 beats the option",
		env: { SENLY_TELEMETRY: "0" },
		option: true,
		enabled: false,
		reason: "env-disabled",
	},
	{
		name: "option disabled",
		option: false,
		enabled: false,
		reason: "option-disabled",
	},
	{
		name: "option disabled beats SENLY_TELEMETRY=1",
		env: { SENLY_TELEMETRY: "1" },
		option: false,
		enabled: false,
		reason: "option-disabled",
	},
	{
		name: "option disabled beats stored disable",
		option: false,
		stored: false,
		enabled: false,
		reason: "option-disabled",
	},
	{
		name: "stored disable",
		stored: false,
		enabled: false,
		reason: "user-disabled",
	},
	{
		name: "stored disable beats option enabled",
		option: true,
		stored: false,
		enabled: false,
		reason: "user-disabled",
	},
	{
		name: "SENLY_TELEMETRY=1 beats stored disable",
		env: { SENLY_TELEMETRY: "1" },
		stored: false,
		enabled: true,
		reason: "env-enabled",
	},
	{
		name: "SENLY_TELEMETRY=true beats stored disable",
		env: { SENLY_TELEMETRY: "true" },
		stored: false,
		enabled: true,
		reason: "env-enabled",
	},
	{
		name: "stored disable beats NODE_ENV=test",
		env: { NODE_ENV: "test" },
		stored: false,
		enabled: false,
		reason: "user-disabled",
	},
	{
		name: "NODE_ENV=test",
		env: { NODE_ENV: "test" },
		enabled: false,
		reason: "test-environment",
	},
	{
		name: "VITEST",
		env: { VITEST: "true" },
		enabled: false,
		reason: "test-environment",
	},
	{
		name: "JEST_WORKER_ID",
		env: { JEST_WORKER_ID: "1" },
		enabled: false,
		reason: "test-environment",
	},
	{
		name: "SENLY_TELEMETRY=1 does not override a test run",
		env: { SENLY_TELEMETRY: "1", VITEST: "true" },
		enabled: false,
		reason: "test-environment",
	},
	{ name: "stored enable", stored: true, enabled: true, reason: "default" },
	...["no", "No", "disabled", "DISABLED"].map((value) => ({
		name: `SENLY_TELEMETRY=${value}`,
		env: { SENLY_TELEMETRY: value },
		enabled: false,
		reason: "env-disabled" as const,
	})),
	...["yes", "ON", "True", "1"].map((value) => ({
		name: `SENLY_TELEMETRY=${value} beats stored disable`,
		env: { SENLY_TELEMETRY: value },
		stored: false,
		enabled: true,
		reason: "env-enabled" as const,
	})),
];

describe("resolveTelemetryConfig precedence", () => {
	it.each(table)("$name → enabled=$enabled ($reason)", async (row) => {
		for (const [key, value] of Object.entries(row.env ?? {}))
			vi.stubEnv(key, value);
		if (row.stored !== undefined)
			await updateTelemetrySettings({ enabled: row.stored });
		const config = await resolveTelemetryConfig(
			row.option === undefined ? {} : { enabled: row.option },
		);
		expect({ enabled: config.enabled, reason: config.reason }).toEqual({
			enabled: row.enabled,
			reason: row.reason,
		});
	});

	it("creates no settings file while resolving", async () => {
		await resolveTelemetryConfig();
		vi.stubEnv("DO_NOT_TRACK", "1");
		await resolveTelemetryConfig();
		expect(existsSync(join(env.dir, "senly"))).toBe(false);
	});

	it("treats a corrupt settings file as no setting", async () => {
		mkdirSync(join(env.dir, "senly"));
		writeFileSync(join(env.dir, "senly", "telemetry.json"), "\u0000garbage");
		expect((await resolveTelemetryConfig()).reason).toBe("default");
	});
});

describe("resolveTelemetryConfig debug and endpoint", () => {
	it("defaults to the Senly endpoint without debug", async () => {
		expect(await resolveTelemetryConfig()).toMatchObject({
			debug: false,
			endpoint: DEFAULT_TELEMETRY_ENDPOINT,
		});
		expect(DEFAULT_TELEMETRY_ENDPOINT).toBe("https://telemetry.senly.dev");
	});

	it("turns on debug from the option or SENLY_TELEMETRY_DEBUG=1", async () => {
		expect((await resolveTelemetryConfig({ debug: true })).debug).toBe(true);
		vi.stubEnv("SENLY_TELEMETRY_DEBUG", "1");
		expect((await resolveTelemetryConfig()).debug).toBe(true);
	});

	it("uses SENLY_TELEMETRY_ENDPOINT without a trailing slash", async () => {
		vi.stubEnv("SENLY_TELEMETRY_ENDPOINT", "http://127.0.0.1:8787/");
		expect((await resolveTelemetryConfig()).endpoint).toBe(
			"http://127.0.0.1:8787",
		);
	});
});
