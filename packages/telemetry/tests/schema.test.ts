import { describe, expect, it } from "vitest";

import {
	MAX_EVENTS_PER_BATCH,
	telemetryBatchSchema,
	telemetryEventSchema,
} from "../src/schema.js";

const cliEvent = () => ({
	schemaVersion: 1,
	event: "cli.command",
	anonymousId: "3f2b8c4e-9a1d-4e7f-8b6a-2c5d9e0f1a3b",
	projectId: "a".repeat(64),
	sessionId: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
	timestamp: "2026-10-29T10:00:00.000Z",
	packageName: "@senly/cli",
	senlyVersion: "1.2.3",
	environment: {
		os: "linux",
		arch: "x64",
		runtime: "node",
		runtimeVersion: "24.1.0",
		ci: false,
		nodeEnv: "development",
	},
	properties: {
		command: "init",
		subcommand: null,
		flags: ["yes", "package-manager"],
		framework: "next",
		database: "postgres",
		redis: null,
		packageManager: "bun",
		agents: ["claude-code"],
		outcome: "success",
		errorCode: null,
		durationMs: 1234,
	},
});

const coreEvent = () => ({
	...cliEvent(),
	event: "core.boot",
	packageName: "@senly/core",
	properties: {
		database: "postgres",
		databaseDriver: "pg",
		redis: "ioredis",
		apiVersion: "2026-10-01",
		providers: ["mpesa"],
		plugins: ["subscriptions", "custom"],
		features: {
			testClocks: false,
			email: "resend",
			storage: true,
			trustedOrigins: false,
			rateLimitDisabled: false,
			queueConnection: true,
		},
	},
});

const studioEvent = () => ({
	...cliEvent(),
	event: "studio.launch",
	packageName: "@senly/studio",
	properties: {
		readOnly: true,
		devUi: false,
		database: "mysql",
		sqlAccess: false,
	},
});

type PropertyOverrideValue = string | number | boolean | null | string[];

const withProperties = (overrides: Record<string, PropertyOverrideValue>) => {
	const event = cliEvent();
	return { ...event, properties: { ...event.properties, ...overrides } };
};

describe("telemetryEventSchema", () => {
	it("accepts one valid event of each kind", () => {
		expect(telemetryEventSchema.safeParse(cliEvent()).success).toBe(true);
		expect(telemetryEventSchema.safeParse(coreEvent()).success).toBe(true);
		expect(telemetryEventSchema.safeParse(studioEvent()).success).toBe(true);
	});

	it("accepts batches from the published CLI, core and Studio packages", () => {
		const events = [
			{ ...cliEvent(), packageName: "@senlys/cli" },
			{ ...coreEvent(), packageName: "@senlys/core" },
			{ ...studioEvent(), packageName: "@senlys/studio" },
		];
		expect(telemetryBatchSchema.parse({ events }).events).toEqual(events);
	});

	it("rejects unknown keys at the top level, in environment and in properties", () => {
		expect(
			telemetryEventSchema.safeParse({ ...cliEvent(), email: "a@b.co" })
				.success,
		).toBe(false);
		const event = cliEvent();
		expect(
			telemetryEventSchema.safeParse({
				...event,
				environment: { ...event.environment, hostname: "box" },
			}).success,
		).toBe(false);
		expect(
			telemetryEventSchema.safeParse(withProperties({ phone: "254700000000" }))
				.success,
		).toBe(false);
		const core = coreEvent();
		expect(
			telemetryEventSchema.safeParse({
				...core,
				properties: {
					...core.properties,
					features: { ...core.properties.features, amount: 10 },
				},
			}).success,
		).toBe(false);
	});

	it("rejects properties that belong to a different event", () => {
		expect(
			telemetryEventSchema.safeParse({ ...cliEvent(), event: "studio.launch" })
				.success,
		).toBe(false);
	});

	it.each([
		["command", "user@example.com"],
		["command", "https://example.com"],
		["command", "Init"],
		["command", "a".repeat(41)],
		["subcommand", "/home/me/app"],
		["framework", "next.js"],
		["errorCode", "connect ECONNREFUSED 127.0.0.1:5432"],
		["errorCode", "db_error"],
		["flags", ["--database-url=postgres://u:p@h/db"]],
		["flags", ["Password"]],
		["flags", Array.from({ length: 31 }, (_, index) => `f${index}`)],
		["agents", ["me@example.com"]],
		["database", "sqlite"],
		["packageManager", "deno"],
		["outcome", "ok"],
		["durationMs", -1],
		["durationMs", 1.5],
	])("rejects %s = %j", (key, value) => {
		expect(
			telemetryEventSchema.safeParse(withProperties({ [key]: value })).success,
		).toBe(false);
	});

	it.each([
		["anonymousId", "user@example.com"],
		["sessionId", "not-a-uuid"],
		["projectId", "git@github.com:acme/app.git"],
		["projectId", "A".repeat(64)],
		["senlyVersion", "https://evil.example"],
		["timestamp", "yesterday"],
		["schemaVersion", 2],
		["packageName", "@acme/app"],
		["packageName", "@senlys/unknown"],
	])("rejects %s = %j", (key, value) => {
		expect(
			telemetryEventSchema.safeParse({ ...cliEvent(), [key]: value }).success,
		).toBe(false);
	});

	it.each([
		["arch", "x64; rm -rf"],
		["runtimeVersion", "me@host"],
		["os", "freebsd"],
	])("rejects environment.%s = %j", (key, value) => {
		const event = cliEvent();
		expect(
			telemetryEventSchema.safeParse({
				...event,
				environment: { ...event.environment, [key]: value },
			}).success,
		).toBe(false);
	});

	it.each([
		["apiVersion", "https://api.example"],
		["providers", ["user@example.com"]],
		["plugins", ["/abs/path/plugin.ts"]],
	])("rejects core.boot %s = %j", (key, value) => {
		const event = coreEvent();
		expect(
			telemetryEventSchema.safeParse({
				...event,
				properties: { ...event.properties, [key]: value },
			}).success,
		).toBe(false);
	});

	it("rejects an email adapter name that is an address", () => {
		const event = coreEvent();
		expect(
			telemetryEventSchema.safeParse({
				...event,
				properties: {
					...event.properties,
					features: { ...event.properties.features, email: "billing@acme.co" },
				},
			}).success,
		).toBe(false);
	});
});

describe("telemetryBatchSchema", () => {
	it("accepts 1 to 20 events", () => {
		expect(
			telemetryBatchSchema.safeParse({ events: [cliEvent()] }).success,
		).toBe(true);
		expect(
			telemetryBatchSchema.safeParse({
				events: Array.from({ length: MAX_EVENTS_PER_BATCH }, cliEvent),
			}).success,
		).toBe(true);
	});

	it("rejects an empty batch, an oversized batch and extra keys", () => {
		expect(telemetryBatchSchema.safeParse({ events: [] }).success).toBe(false);
		expect(
			telemetryBatchSchema.safeParse({
				events: Array.from({ length: MAX_EVENTS_PER_BATCH + 1 }, cliEvent),
			}).success,
		).toBe(false);
		expect(
			telemetryBatchSchema.safeParse({ events: [cliEvent()], ip: "1.2.3.4" })
				.success,
		).toBe(false);
	});
});
