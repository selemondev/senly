import { darajaCatalogEntry, darajaMode } from "@senly/provider/catalog";
import { daraja } from "@senly/provider/daraja";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { initSenly } from "@/core/init/base";
import { inspectConfigured } from "@/core/providers/configured";
import { loadProviders, readProviderEnvironment } from "@/core/providers/load";
import type { SenlyOptions } from "@/core/types/init";
import { partialFake } from "@/test-support/partial-fake";

const inspectDaraja = () =>
	loadProviders({
		catalog: [darajaCatalogEntry],
		baseURL: process.env.SENLY_URL ?? null,
		env: readProviderEnvironment([darajaCatalogEntry]),
		storedMode: null,
	});
const RUNTIME = Symbol.for("senly.runtime");

const perimeterWarned = (): boolean => {
	// SAFETY: the runtime scope is written only by runtime/instance.ts, always as { warned: Set<string> }.
	const runtime = (globalThis as Record<symbol, { warned: Set<string> }>)[
		RUNTIME
	];
	return runtime?.warned.has("security.perimeter.unprotected") ?? false;
};

const neverInit = () => new Promise<never>(() => {});

const options = partialFake<SenlyOptions>({
	version: "2026-11-26",
	database: {},
	redis: {},
	trustedIpHeaders: ["x-real-ip"],
});

describe("Daraja catalog environment selection and startup perimeter", () => {
	const savedStudio = process.env.SENLY_STUDIO;
	test.each(["test", "live"] as const)(
		"configured Daraja uses explicit %s mode regardless of NODE_ENV",
		async (mode) => {
			vi.stubEnv("NODE_ENV", mode === "live" ? "development" : "production");
			vi.stubEnv(
				"DARAJA_CALLBACK_TOKEN_SECRET",
				"confidential-testing-secret-for-callbacks",
			);
			const { input, report, baseURL } = inspectConfigured({
				providers: { mobile: daraja() },
				mode,
				baseURL: "https://billing.acme.test",
			});
			expect(report.mode).toBe(mode);
			expect(report.providers[0]?.status).toBe("active");
			const connected = await input.providers.mobile!.connect({
				key: "mobile",
				mode,
				baseURL,
			});
			try {
				expect(connected.callbacks.some((route) => route.name === "stk")).toBe(
					true,
				);
			} finally {
				await connected.shutdown?.();
			}
		},
	);

	beforeEach(() => {
		// SAFETY: see perimeterWarned.
		(globalThis as Record<symbol, { warned: Set<string> }>)[
			RUNTIME
		]?.warned.clear();
		delete process.env.SENLY_STUDIO;
		vi.stubEnv("DARAJA_CONSUMER_KEY", "ck_live_acme");
		vi.stubEnv("DARAJA_CONSUMER_SECRET", "cs_live_acme");
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "600123");
		vi.stubEnv("DARAJA_PASS_KEY", "pk_live_acme");
		vi.stubEnv(
			"SENLY_SECRET",
			`whsec_${Buffer.alloc(32, 7).toString("base64")}`,
		);
		for (const name of [
			"TEST",
			"SENLY_URL",
			"NEXT_PUBLIC_SENLY_URL",
			"PUBLIC_SENLY_URL",
			"NUXT_PUBLIC_SENLY_URL",
			"BASE_URL",
			"DARAJA_ENVIRONMENT",
		]) {
			vi.stubEnv(name, undefined);
		}
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		if (savedStudio === undefined) delete process.env.SENLY_STUDIO;
		else process.env.SENLY_STUDIO = savedStudio;
	});

	test.each([undefined, "staging"])(
		"with NODE_ENV=%s the production Daraja host is used, and an http:// SENLY_URL leaves M-PESA inactive without stopping startup",
		async (nodeEnv) => {
			vi.stubEnv("NODE_ENV", nodeEnv);
			vi.stubEnv("SENLY_URL", "http://billing.acme.test");

			expect(darajaMode(readProviderEnvironment([darajaCatalogEntry]))).toBe(
				"live",
			);
			expect(() => initSenly(options, neverInit)).not.toThrow();
			const [mpesa] = (await inspectDaraja()).providers;
			expect(mpesa?.networks[0]?.reasons).toEqual([
				expect.objectContaining({
					type: "invalid_variable",
					variable: "baseURL",
					code: "CALLBACK_URL_NOT_HTTPS",
				}),
			]);
		},
	);

	test.each(["development", "dev", "test"])(
		"with NODE_ENV=%s the sandbox host is used and an http:// SENLY_URL starts without the perimeter warning",
		(nodeEnv) => {
			vi.stubEnv("NODE_ENV", nodeEnv);
			vi.stubEnv("SENLY_URL", "http://billing.acme.test");

			expect(darajaMode(readProviderEnvironment([darajaCatalogEntry]))).toBe(
				"test",
			);
			expect(() => initSenly(options, neverInit)).not.toThrow();
			expect(perimeterWarned()).toBe(false);
		},
	);

	test.each([undefined, "staging", "production"])(
		"with NODE_ENV=%s and no trustedOrigins the perimeter warning is logged",
		(nodeEnv) => {
			vi.stubEnv("NODE_ENV", nodeEnv);
			vi.stubEnv("SENLY_URL", "https://billing.acme.test");

			expect(() =>
				initSenly({ ...options, baseURL: undefined }, neverInit),
			).not.toThrow();
			expect(perimeterWarned()).toBe(true);
		},
	);

	test.each([
		["DARAJA_BUSINESS_SHORT_CODE", "174379"],
		[
			"DARAJA_PASS_KEY",
			"bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919",
		],
	])(
		"starts with the public sandbox %s on the production host and leaves M-PESA inactive",
		async (variable, value) => {
			vi.stubEnv("NODE_ENV", "production");
			vi.stubEnv("SENLY_URL", "https://billing.acme.test");
			vi.stubEnv(variable, value);

			expect(() => initSenly(options, neverInit)).not.toThrow();
			const [mpesa] = (await inspectDaraja()).providers;
			expect(mpesa?.status).toBe("inactive");
			expect(mpesa?.networks[0]?.reasons).toEqual([
				expect.objectContaining({ type: "invalid_variable", variable }),
			]);
		},
	);

	test("DARAJA_ENVIRONMENT=production selects the production host and refuses shortcode 174379 under NODE_ENV=staging", async () => {
		vi.stubEnv("NODE_ENV", "staging");
		vi.stubEnv("SENLY_URL", "https://billing.acme.test");
		vi.stubEnv("DARAJA_ENVIRONMENT", "production");
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");

		expect(darajaMode(readProviderEnvironment([darajaCatalogEntry]))).toBe(
			"live",
		);
		const [mpesa] = (await inspectDaraja()).providers;
		expect(mpesa?.networks[0]?.reasons).toEqual([
			expect.objectContaining({
				type: "invalid_variable",
				variable: "DARAJA_BUSINESS_SHORT_CODE",
				code: "DARAJA_SANDBOX_SHORT_CODE_IN_PRODUCTION",
			}),
		]);
	});

	test.each(["development", "dev", "test"])(
		"DARAJA_ENVIRONMENT=production under NODE_ENV=%s leaves M-PESA inactive and starts",
		async (nodeEnv) => {
			vi.stubEnv("NODE_ENV", nodeEnv);
			vi.stubEnv("DARAJA_ENVIRONMENT", "production");

			expect(() => initSenly(options, neverInit)).not.toThrow();
			const [mpesa] = (await inspectDaraja()).providers;
			expect(mpesa?.networks[0]?.reasons).toEqual([
				expect.objectContaining({
					type: "invalid_variable",
					variable: "DARAJA_ENVIRONMENT",
					code: "DARAJA_PRODUCTION_HOST_OUTSIDE_PRODUCTION",
					fix: expect.stringContaining("NODE_ENV to production"),
				}),
			]);
		},
	);

	test("DARAJA_ENVIRONMENT=sandbox selects the sandbox host under NODE_ENV=production", async () => {
		vi.stubEnv("NODE_ENV", "production");
		vi.stubEnv("DARAJA_ENVIRONMENT", "sandbox");
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
		vi.stubEnv("SENLY_URL", "https://billing.acme.test");

		expect(darajaMode(readProviderEnvironment([darajaCatalogEntry]))).toBe(
			"test",
		);
		const report = await inspectDaraja();
		expect(report.mode).toBe("test");
		expect(report.providers[0]?.status).toBe("active");
	});

	test("an unknown DARAJA_ENVIRONMENT leaves M-PESA inactive", async () => {
		vi.stubEnv("NODE_ENV", "development");
		vi.stubEnv("DARAJA_ENVIRONMENT", "live");

		const [mpesa] = (await inspectDaraja()).providers;
		expect(mpesa?.networks[0]?.reasons).toEqual([
			expect.objectContaining({
				type: "invalid_variable",
				variable: "DARAJA_ENVIRONMENT",
				code: "DARAJA_ENVIRONMENT_UNKNOWN",
				fix: expect.stringContaining("sandbox or production"),
			}),
		]);
	});

	test("accepts the public sandbox shortcode and passkey on the sandbox host", () => {
		vi.stubEnv("NODE_ENV", "development");
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
		vi.stubEnv(
			"DARAJA_PASS_KEY",
			"bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919",
		);

		expect(() => initSenly(options, neverInit)).not.toThrow();
	});
});
