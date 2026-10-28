import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { initSenly } from "@/core/init/base";
import type { SenlyOptions } from "@/core/types/init";

const STARTUP_ERROR =
	"Tunnel plugin is enabled but missing environment variables: SENLY_TUNNEL_CLOUDFLARE_TOKEN";

// SAFETY: the context never resolves, so nothing reads the stub database or Redis client.
const failedStart = (baseURL: string) => {
	const startup = Promise.reject(new Error(STARTUP_ERROR));
	startup.catch(() => {});
	const senly = initSenly(
		{
			database: {},
			redis: {},
			secret: "whsec_test",
			baseURL,
		} as unknown as SenlyOptions,
		() => startup,
	);
	// `$queues` derives from the failed startup; only the handler is under test.
	senly.$queues.catch(() => {});
	return senly;
};

const request = () =>
	new Request("http://localhost:3000/api/billing/payment_intents");

describe("requests after Senly failed to start", () => {
	beforeEach(() => {
		vi.stubEnv("DARAJA_CONSUMER_KEY", "key");
		vi.stubEnv("DARAJA_CONSUMER_SECRET", "secret");
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "174379");
		vi.stubEnv("DARAJA_PASS_KEY", "pass");
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	test("development answers with the startup error so the fix is visible", async () => {
		vi.stubEnv("NODE_ENV", "development");

		const response = await failedStart("http://localhost:3000").handler(
			request(),
		);

		expect(response.status).toBe(500);
		expect(await response.json()).toMatchObject({
			error: { code: "STARTUP_FAILED", status: 500, message: STARTUP_ERROR },
		});
	});

	test("production keeps the startup error out of the response", async () => {
		vi.stubEnv("NODE_ENV", "production");

		const response = await failedStart("https://billing.acme.test").handler(
			request(),
		);
		const body = await response.json();

		expect(response.status).toBe(500);
		expect(body.error.code).toBe("STARTUP_FAILED");
		expect(JSON.stringify(body)).not.toContain("SENLY_TUNNEL_CLOUDFLARE_TOKEN");
	});
});
