import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createPaymentContext } from "@/core/context/create-payment-context";
import { cloudflare } from "@/core/plugins/tunnel";
import { registerPaybillUrls } from "@/core/providers/daraja/register-paybill-urls";
import {
	resolveC2BUrls,
	resolveCallbackUrl,
} from "@/core/providers/daraja/utils";
import { installProviderEnvironment } from "@/core/providers/load";
import type { EnvSnapshot } from "@/core/providers/types";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import { getTrustedRequestIp } from "@/core/utils/request-ip";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import { partialFake } from "@/test-support/partial-fake";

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
	vi.stubEnv("DARAJA_PULL_NOMINATED_NUMBER", undefined);
});

afterEach(() => {
	uninstall();
	vi.unstubAllEnvs();
});

describe("callback URLs after SENLY_URL and NODE_ENV change at runtime", () => {
	it("keeps the STK callback URL on the startup SENLY_URL with no tunnel rewrite", () => {
		expect(resolveCallbackUrl(undefined, "https://t.acme.test")).toBe(
			"https://billing.acme.test/api/billing/payment_intents/callback",
		);
	});

	it("keeps the C2B URLs on the startup SENLY_URL", () => {
		expect(resolveC2BUrls(undefined)).toEqual({
			confirmation_url:
				"https://billing.acme.test/api/billing/providers/daraja/c2b/confirmation",
			validation_url:
				"https://billing.acme.test/api/billing/providers/daraja/c2b/validation",
		});
	});

	it("registers paybill URLs on the startup SENLY_URL", async () => {
		const sent: string[] = [];

		await registerPaybillUrls({
			options: {},
			responseType: "Completed",
			client: {
				registerC2BUrls: async (request) => {
					sent.push(request.confirmation_url, request.validation_url);
					return {
						OriginatorCoversationID: "orig_1",
						ResponseCode: "0",
						ResponseDescription: "Success",
					};
				},
			},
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
