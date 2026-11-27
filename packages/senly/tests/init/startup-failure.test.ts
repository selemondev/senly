import { API_ERROR_GUIDANCE } from "@senly/errors";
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
			baseURL,
			trustedIpHeaders: ["x-real-ip"],
		} as unknown as SenlyOptions,
		() => startup,
	);
	senly.$queues.catch(() => {});
	return senly;
};

const request = () =>
	new Request("http://localhost:3000/api/billing/payment_intents");

describe("requests after Senly failed to start", () => {
	beforeEach(() => {
		vi.stubEnv(
			"SENLY_WEBHOOK_SECRET",
			"whsec_MfKQ9r8GKYqrTwjUPD8ILPZIjRSB9AYP6x6BH4KW8n0",
		);
		vi.stubEnv("DARAJA_CONSUMER_KEY", "key");
		vi.stubEnv("DARAJA_CONSUMER_SECRET", "secret");
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "600123");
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

	test("tells an agent to read the server log and fix the named configuration", async () => {
		vi.stubEnv("NODE_ENV", "development");

		const response = await failedStart("http://localhost:3000").handler(
			request(),
		);
		const { error } = await response.json();

		expect(error.agent).toEqual({
			retry: "none",
			needs_customer: false,
			instruction:
				"Do not retry; read the server log for the startup error, fix the configuration it names, then restart the server.",
		});
		expect(error.agent).toEqual(API_ERROR_GUIDANCE.STARTUP_FAILED?.agent);
		expect(error.action).toBe(API_ERROR_GUIDANCE.STARTUP_FAILED?.action);
	});
});
