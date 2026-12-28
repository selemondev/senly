import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { LoadedConfig } from "../../src/core/config";
import { apiErrorAgent, resolveDevApp, URL_ENV } from "../../src/core/dev-app";
import { CliError } from "../../src/core/errors";

const loaded = (
	baseURL: string | undefined,
	basePath = "/api/billing",
): LoadedConfig => ({
	path: "/app/src/billing.ts",
	instance: { $schema: {}, options: {} },
	basePath,
	baseURL,
	envOrigins: {},
});

const saved: Record<string, string | undefined> = {};

beforeEach(() => {
	for (const key of URL_ENV) {
		saved[key] = process.env[key];
		delete process.env[key];
	}
});

afterEach(() => {
	for (const key of URL_ENV) {
		if (saved[key] === undefined) delete process.env[key];
		else process.env[key] = saved[key];
	}
});

const resolve = (config: LoadedConfig, url?: string) =>
	resolveDevApp(config, { url, rerun: "senly trigger" }).apiURL;

describe("resolveDevApp lookup order", () => {
	it("prefers --url over baseURL and every variable", () => {
		for (const key of URL_ENV)
			process.env[key] =
				`http://${key.toLowerCase().replaceAll("_", "-")}.test`;
		expect(resolve(loaded("http://base.test"), "http://flag.test")).toBe(
			"http://flag.test/api/billing",
		);
	});

	it("prefers baseURL over every variable", () => {
		for (const key of URL_ENV)
			process.env[key] =
				`http://${key.toLowerCase().replaceAll("_", "-")}.test`;
		expect(resolve(loaded("http://base.test"))).toBe(
			"http://base.test/api/billing",
		);
	});

	it("takes the variables in the documented order", () => {
		const order = [
			"SENLY_URL",
			"NEXT_PUBLIC_SENLY_URL",
			"PUBLIC_SENLY_URL",
			"NUXT_PUBLIC_SENLY_URL",
		];
		expect(URL_ENV).toEqual(order);
		for (const key of order)
			process.env[key] =
				`http://${key.toLowerCase().replaceAll("_", "-")}.test`;
		for (const key of order) {
			expect(resolve(loaded(undefined))).toBe(
				`http://${key.toLowerCase().replaceAll("_", "-")}.test/api/billing`,
			);
			delete process.env[key];
		}
	});

	it("skips a variable set to an empty string", () => {
		process.env.SENLY_URL = "";
		process.env.PUBLIC_SENLY_URL = "http://public.test";
		expect(resolve(loaded(undefined))).toBe("http://public.test/api/billing");
	});

	it("replaces the billing base path when the address has a path", () => {
		process.env.SENLY_URL = "http://localhost:3000/custom/";
		expect(resolve(loaded(undefined))).toBe("http://localhost:3000/custom");
	});

	it("fails with missing_url when nothing is set", () => {
		expect(() => resolve(loaded(undefined))).toThrow(CliError);
		try {
			resolve(loaded(undefined));
		} catch (error) {
			expect(error).toMatchObject({ reason: "missing_url" });
		}
	});
});

it("keeps valid server instructions and ignores conflicting retry delays", () => {
	const agent = {
		retry: "after_wait",
		needs_customer: false,
		instruction: "Check again.",
	};
	expect(apiErrorAgent({ error: { agent } })).toBeUndefined();
	expect(
		apiErrorAgent({
			error: { agent: { ...agent, retry: "none", wait_seconds: 5 } },
		}),
	).toBeUndefined();
	const valid = { ...agent, wait_seconds: 5 };
	expect(
		apiErrorAgent({ error: { agent: { ...valid, detail: "internal" } } }),
	).toEqual(valid);
});
