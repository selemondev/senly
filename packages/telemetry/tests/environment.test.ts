import { describe, expect, it, vi } from "vitest";

import {
	CI_ENV_VARS,
	detectRuntime,
	getTelemetryEnvironment,
} from "../src/environment.js";
import { telemetryEnvironmentSchema } from "../src/schema.js";
import { useCleanTelemetryEnv } from "./support.js";

useCleanTelemetryEnv();

describe("getTelemetryEnvironment", () => {
	it("produces a block the schema accepts", () => {
		expect(
			telemetryEnvironmentSchema.parse(getTelemetryEnvironment()),
		).toBeTruthy();
	});

	it("detects the Node.js runtime this test runs on", () => {
		expect(getTelemetryEnvironment()).toMatchObject({
			runtime: typeof globalThis.Bun === "undefined" ? "node" : "bun",
		});
	});

	it("detects Cloudflare Workers from the navigator user agent", () => {
		vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
		expect(detectRuntime()).toBe("workerd");
		expect(
			telemetryEnvironmentSchema.parse(getTelemetryEnvironment()).runtime,
		).toBe("workerd");
	});

	it.each([
		[{ CI: "true" }, true],
		[{ CI: "1" }, true],
		[{ GITHUB_ACTIONS: "true" }, true],
		[{ BUILD_NUMBER: "42" }, true],
		[{ CI: "false" }, false],
		[{ CI: "0" }, false],
		[{}, false],
	])("reports ci for %j as %s", (vars, ci) => {
		for (const key of CI_ENV_VARS) vi.stubEnv(key, undefined);
		for (const [key, value] of Object.entries(vars)) vi.stubEnv(key, value);
		expect(getTelemetryEnvironment().ci).toBe(ci);
	});

	it.each([
		["production", "production"],
		["development", "development"],
		["dev", "development"],
		["test", "test"],
		["staging", "other"],
	])("maps NODE_ENV=%s to %s", (value, expected) => {
		vi.stubEnv("NODE_ENV", value);
		expect(getTelemetryEnvironment().nodeEnv).toBe(expected);
	});
});
