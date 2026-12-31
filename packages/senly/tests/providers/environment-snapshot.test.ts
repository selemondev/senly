import { daraja, registerPaybillUrls } from "@senly/provider/daraja";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createPaymentContext } from "@/core/context/create-payment-context";
import { cloudflare } from "@/core/plugins/tunnel";
import { inspectConfigured } from "@/core/providers/configured";
import { providerEnvironment } from "@/core/providers/load";
import type { EnvSnapshot } from "@/core/providers/types";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import { getTrustedRequestIp } from "@/core/utils/request-ip";
import { baseURLFromEnvironment } from "@/core/utils/url";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import { partialFake } from "@/test-support/partial-fake";
import { installProviderEnvironment } from "@/test-support/provider-scope";

const STARTUP: EnvSnapshot = Object.freeze({
	NODE_ENV: "production",
	SENLY_URL: "https://billing.acme.test/api/billing",
});

let uninstall: () => void = () => {};

beforeEach(() => {
	uninstall = installProviderEnvironment(STARTUP);
	vi.stubEnv("NODE_ENV", "development");
	vi.stubEnv("SENLY_URL", "https://moved.acme.test/api/billing");
	stubDarajaCollectEnv();
	vi.stubEnv("DARAJA_CALLBACK_TOKEN_SECRET", "startup-provider-callback-token");
	vi.stubEnv("DARAJA_C2B_ENABLED", "true");
	vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "600000");
});

afterEach(() => {
	uninstall();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

const startupOptions = () => ({
	baseURL: baseURLFromEnvironment(providerEnvironment()) ?? undefined,
	mode: "live" as const,
	providers: { daraja: daraja() },
});
function callback(name: string) {
	const { report } = inspectConfigured(startupOptions());
	return report.providers[0]?.callbacks?.find((route) => route.name === name)
		?.url;
}

describe("callback URLs after SENLY_URL and NODE_ENV change at runtime", () => {
	it("keeps the STK callback URL on the startup SENLY_URL with no tunnel rewrite", () => {
		expect(callback("stk")).toBe(
			"https://billing.acme.test/api/billing/providers/daraja/stk",
		);
	});

	it("keeps the C2B URLs on the startup SENLY_URL", () => {
		expect({
			confirmation_url: callback("c2bConfirmation"),
			validation_url: callback("c2bValidation"),
		}).toEqual({
			confirmation_url:
				"https://billing.acme.test/api/billing/providers/daraja/c2b/confirmation",
			validation_url:
				"https://billing.acme.test/api/billing/providers/daraja/c2b/validation",
		});
	});

	it("registers paybill URLs on the startup SENLY_URL", async () => {
		const sent: string[] = [];

		vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
			if (init.method === "GET")
				return Response.json({ access_token: "mock", expires_in: 3600 });
			const body = JSON.parse(String(init.body));
			sent.push(body.ConfirmationURL, body.ValidationURL);
			return Response.json({
				OriginatorCoversationID: "orig_1",
				ResponseCode: "0",
				ResponseDescription: "Success",
			});
		});
		await registerPaybillUrls({
			options: startupOptions(),
			responseType: "Completed",
		});
		expect(sent).toEqual([
			"https://billing.acme.test/api/billing/providers/daraja/c2b/confirmation",
			"https://billing.acme.test/api/billing/providers/daraja/c2b/validation",
		]);
	});

	it("sets the context base URL from the startup SENLY_URL", async () => {
		const ctx = await createPaymentContext(
			partialFake<DBAdapter<SenlyOptions>>({}),
			partialFake<SenlyOptions>({
				version: "2026-11-26",
				database: partialFake<SenlyOptions["database"]>({}),
				redis: partialFake<SenlyOptions["redis"]>({}),
				trustedIpHeaders: ["x-real-ip"],
			}),
		);

		expect(ctx.baseURL).toBe("https://billing.acme.test/api/billing");
	});
});

describe("request decisions after NODE_ENV changes at runtime", () => {
	it("keeps cf-connecting-ip untrusted with the tunnel plugin", () => {
		expect(
			getTrustedRequestIp(
				new Headers({ "cf-connecting-ip": "196.201.214.200" }),
				{ plugins: [cloudflare()] },
			),
		).toBeNull();
	});
});
