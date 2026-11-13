import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { initSenly } from "@/core/init/base";
import { resolveMpesaEnvironment } from "@/core/providers/daraja/certificates";
import type { SenlyOptions } from "@/core/types/init";

const RUNTIME = Symbol.for("senly.runtime");

const perimeterWarned = (): boolean => {
	// SAFETY: the runtime scope is written only by runtime/instance.ts, always as { warned: Set<string> }.
	const runtime = (globalThis as Record<symbol, { warned: Set<string> }>)[
		RUNTIME
	];
	return runtime?.warned.has("security.perimeter.unprotected") ?? false;
};

const neverInit = () => new Promise<never>(() => {});

// SAFETY: the context never resolves, so nothing reads the stub database or Redis client.
const options = {
	database: {},
	redis: {},
	secret: `whsec_${Buffer.alloc(32, 7).toString("base64")}`,
	trustedIpHeaders: ["x-real-ip"],
} as unknown as SenlyOptions;

describe("Daraja environment selection at startup", () => {
	const savedStudio = process.env.SENLY_STUDIO;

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
		for (const name of [
			"TEST",
			"SENLY_WEBHOOK_SECRET",
			"SENLY_URL",
			"NEXT_PUBLIC_SENLY_URL",
			"PUBLIC_SENLY_URL",
			"NUXT_PUBLIC_SENLY_URL",
			"BASE_URL",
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
		"with NODE_ENV=%s the production Daraja host is used, so an http:// SENLY_URL is refused as in production",
		(nodeEnv) => {
			vi.stubEnv("NODE_ENV", nodeEnv);
			vi.stubEnv("SENLY_URL", "http://billing.acme.test");

			expect(resolveMpesaEnvironment()).toBe("production");
			expect(() => initSenly(options, neverInit)).toThrow(
				/SENLY_URL: must be an https:\/\/ URL/,
			);
		},
	);

	test.each(["development", "dev", "test"])(
		"with NODE_ENV=%s the sandbox host is used and an http:// SENLY_URL starts without the perimeter warning",
		(nodeEnv) => {
			vi.stubEnv("NODE_ENV", nodeEnv);
			vi.stubEnv("SENLY_URL", "http://billing.acme.test");

			expect(resolveMpesaEnvironment()).toBe("sandbox");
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
		"refuses the public sandbox %s when the production Daraja host is selected",
		(variable, value) => {
			vi.stubEnv("NODE_ENV", "production");
			vi.stubEnv("SENLY_URL", "https://billing.acme.test");
			vi.stubEnv(variable, value);

			expect(() => initSenly(options, neverInit)).toThrow(
				new RegExp(`${variable}: .*public Daraja sandbox`),
			);
		},
	);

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
