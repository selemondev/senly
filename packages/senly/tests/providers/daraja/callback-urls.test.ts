import {
	resolveC2BUrls,
	PAYMENT_INTENT_CALLBACK_PATH,
	resolveDarajaPathUrl,
	resolveReversalUrls,
	resolveTransactionStatusUrls,
} from "@senly/provider/daraja/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";

import { inspectProviders } from "@/core/providers/load";
import { testDarajaProvider, darajaFixtureEnv } from "@/test-support/daraja";

const BASE = "https://acme.test/api/billing";
afterEach(() => vi.unstubAllEnvs());
const providers = {
	shop: testDarajaProvider({
		...darajaFixtureEnv(),
		DARAJA_C2B_ENABLED: "true",
	}),
};
const routes = async (
	baseURL: string | undefined,
	mode: "live" | "test",
	tunnel = false,
) => {
	const report = await inspectProviders({
		baseURL,
		mode,
		providers,
		plugins: tunnel ? [{ id: "tunnel" }] : [],
	});
	return report.providers.find((p) => p.key === "shop")?.callbacks ?? [];
};
describe("public callback discovery", () => {
	it.each([BASE, BASE + "/"])("keeps the billing path at %s", async (base) => {
		const callbacks = await routes(base, "live");
		expect(callbacks.find((c) => c.name === "stk")?.url).toBe(
			BASE + "/providers/shop/stk",
		);
		expect(callbacks.find((c) => c.name === "c2bValidation")?.url).toBe(
			BASE + "/providers/shop/c2b/validation",
		);
		expect(callbacks.find((c) => c.name === "c2bConfirmation")?.url).toBe(
			BASE + "/providers/shop/c2b/confirmation",
		);
	});
	it("uses the billing path for a bare origin", async () => {
		expect(
			(await routes("https://acme.test", "live")).find((c) => c.name === "stk")
				?.url,
		).toBe(BASE + "/providers/shop/stk");
	});
	it("reads SENLY_URL when no app URL is present", async () => {
		vi.stubEnv("SENLY_URL", "https://env.acme.test/custom");
		expect(
			(await routes(undefined, "live")).find((c) => c.name === "stk")?.url,
		).toBe("https://env.acme.test/custom/providers/shop/stk");
	});
	it("uses the development tunnel origin with a scoped test path and leaves production unchanged", async () => {
		vi.stubEnv("NODE_ENV", "development");
		vi.stubEnv("SENLY_TUNNEL_CLOUDFLARE_HOSTNAME", "t.acme.test");
		const local = await routes("http://localhost:3000/custom", "test", true);
		expect(local.find((c) => c.name === "stk")?.url).toMatch(
			/^https:\/\/t\.acme\.test\/custom\/scopes\/[a-f0-9]{64}\/providers\/shop\/stk$/,
		);
		expect(
			(await routes(BASE, "live", true)).find((c) => c.name === "stk")?.url,
		).toBe(BASE + "/providers/shop/stk");
		vi.stubEnv("NODE_ENV", "production");
		expect(
			(await routes(BASE, "test", true)).find((c) => c.name === "stk")?.url,
		).toContain(BASE + "/scopes/");
	});
	it("publishes no unreachable HTTP callback without a development tunnel", async () => {
		vi.stubEnv("NODE_ENV", "development");
		expect(await routes("http://localhost:3000/custom", "test")).toEqual([]);
		expect(
			(await routes(BASE, "test")).find((c) => c.name === "stk")?.url,
		).toContain(BASE + "/scopes/");
	});
	it("requires a configured Cloudflare hostname for local tunnel checkout", async () => {
		vi.stubEnv("NODE_ENV", "development");
		vi.stubEnv("SENLY_TUNNEL_CLOUDFLARE_HOSTNAME", "");
		await expect(
			routes("http://localhost:3000/custom", "test", true),
		).rejects.toThrow("SENLY_TUNNEL_CLOUDFLARE_HOSTNAME");
	});
});

it("preserves the local app path for a loopback sandbox client", () => {
	expect(
		resolveDarajaPathUrl(
			PAYMENT_INTENT_CALLBACK_PATH,
			"http://localhost:3000/api/billing",
		),
	).toBe("http://localhost:3000/api/billing/payment_intents/callback");
});

describe("resolveC2BUrls", () => {
	it("builds both URLs under the base path", () => {
		expect(resolveC2BUrls(BASE)).toEqual({
			confirmation_url:
				"https://acme.test/api/billing/providers/daraja/c2b/confirmation",
			validation_url:
				"https://acme.test/api/billing/providers/daraja/c2b/validation",
		});
	});

	it("lets an explicit URL win over the baseURL", () => {
		expect(
			resolveC2BUrls(BASE, { confirmation_url: "https://hooks.test/confirm" })
				.confirmation_url,
		).toBe("https://hooks.test/confirm");
	});
});

describe("resolveTransactionStatusUrls", () => {
	it("targets the shared callback route, same as reversals", () => {
		const urls = resolveTransactionStatusUrls(BASE);
		expect(urls).toEqual(resolveReversalUrls(BASE));
		expect(urls).toEqual({
			result_url: "https://acme.test/api/billing/payment_intents/callback",
			timeout_url: "https://acme.test/api/billing/payment_intents/callback",
		});
	});

	it("lets explicit result and timeout URLs win", () => {
		expect(
			resolveTransactionStatusUrls(BASE, {
				result_url: "https://hooks.test/result",
				timeout_url: "https://hooks.test/timeout",
			}),
		).toEqual({
			result_url: "https://hooks.test/result",
			timeout_url: "https://hooks.test/timeout",
		});
	});
});
