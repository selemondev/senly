import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { initSenly } from "@/core/init/base";
import { resolveMpesaEnvironment } from "@/core/providers/daraja/certificates";
import type { SenlyOptions } from "@/core/types/init";

const SANDBOX_SHORT_CODE = "174379";
const SANDBOX_PASS_KEY =
	"bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919";

const neverInit = () => new Promise<never>(() => {});

// SAFETY: the context never resolves, so nothing reads the stub database or Redis client.
const options = {
	database: {},
	redis: {},
	secret: `whsec_${Buffer.alloc(32, 7).toString("base64")}`,
} as unknown as SenlyOptions;

describe("Daraja environment selection at startup", () => {
	const savedStudio = process.env.SENLY_STUDIO;

	beforeEach(() => {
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

	test("refuses the public sandbox shortcode 174379 and passkey when the production Daraja host is selected", () => {
		vi.stubEnv("NODE_ENV", "production");
		vi.stubEnv("SENLY_URL", "https://billing.acme.test");
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", SANDBOX_SHORT_CODE);
		vi.stubEnv("DARAJA_PASS_KEY", SANDBOX_PASS_KEY);

		expect(resolveMpesaEnvironment()).toBe("production");
		expect(() => initSenly(options, neverInit)).toThrow(/174379/);
	});
});
