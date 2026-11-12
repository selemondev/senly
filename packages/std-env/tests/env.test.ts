import { afterEach, describe, expect, it, vi } from "vitest";

import {
	ENV,
	env,
	getBooleanEnvVar,
	getEnvVar,
	isDevelopment,
	isProductionEnv,
	isStudioRun,
	isTest,
} from "../src/env.js";

const originalEnvironment = { ...process.env };

afterEach(() => {
	for (const key of Object.keys(process.env)) {
		if (!(key in originalEnvironment)) delete process.env[key];
	}
	Object.assign(process.env, originalEnvironment);
});

describe("env", () => {
	it("reads, writes, enumerates, and deletes runtime variables", () => {
		const key = "SENLY_STD_ENV_PROXY_TEST";

		env[key] = "value";

		expect(env[key]).toBe("value");
		expect(process.env[key]).toBe("value");
		expect(Object.keys(env)).toContain(key);

		delete env[key];
		expect(env[key]).toBeUndefined();
	});
});

describe("environment helpers", () => {
	it("returns variables, fallbacks, and parsed booleans", () => {
		const key = "SENLY_STD_ENV_VALUE_TEST";

		delete process.env[key];
		expect(getEnvVar(key)).toBeUndefined();
		expect(getEnvVar(key, "fallback")).toBe("fallback");
		expect(getBooleanEnvVar(key, false)).toBe(false);

		process.env[key] = "FALSE";
		expect(getBooleanEnvVar(key)).toBe(false);

		process.env[key] = "yes";
		expect(getBooleanEnvVar(key)).toBe(true);
	});

	it("reads runtime mode changes live", () => {
		process.env.NODE_ENV = "production";
		expect(isProductionEnv()).toBe(true);
		expect(isDevelopment()).toBe(false);

		process.env.NODE_ENV = "development";
		expect(isProductionEnv()).toBe(false);
		expect(isDevelopment()).toBe(true);

		process.env.NODE_ENV = "test";
		expect(isTest()).toBe(true);
	});

	it.each([
		[undefined, true],
		["", true],
		["staging", true],
		["production", true],
		["development ", true],
		["dev", false],
		["development", false],
		["test", false],
	])(
		"reports production safeguards for NODE_ENV=%j as %s",
		async (nodeEnv, production) => {
			if (nodeEnv === undefined) delete process.env.NODE_ENV;
			else process.env.NODE_ENV = nodeEnv;
			vi.resetModules();
			const fresh = await import("../src/env.js");

			expect(fresh.isProductionEnv()).toBe(production);
			expect(fresh.isProduction).toBe(production);
		},
	);

	it("exposes Senly defaults and live integration variables", () => {
		delete process.env.NODE_ENV;
		delete process.env.PACKAGE_VERSION;
		process.env.SENLY_URL = "https://example.test";

		expect(ENV.NODE_ENV).toBe("production");
		expect(ENV.PACKAGE_VERSION).toBe("0.0.0");
		expect(ENV.SENLY_URL).toBe("https://example.test");
	});
});

describe("isStudioRun", () => {
	const savedStudio = process.env.SENLY_STUDIO;

	afterEach(() => {
		if (savedStudio === undefined) delete process.env.SENLY_STUDIO;
		else process.env.SENLY_STUDIO = savedStudio;
	});

	it("is true only for the exact studio sentinel", () => {
		process.env.SENLY_STUDIO = "1";
		expect(isStudioRun()).toBe(true);

		delete process.env.SENLY_STUDIO;
		expect(isStudioRun()).toBe(false);

		process.env.SENLY_STUDIO = "true";
		expect(isStudioRun()).toBe(false);
	});
});
