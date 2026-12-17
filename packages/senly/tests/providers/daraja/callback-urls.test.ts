import { afterEach, describe, expect, it } from "vitest";

import {
	resolveC2BUrls,
	resolveCallbackUrl,
	resolvePublicBaseUrl,
	resolveReversalUrls,
	resolveTransactionStatusUrls,
} from "@/core/providers/daraja/utils";

const originalEnvironment = { ...process.env };

afterEach(() => {
	for (const key of Object.keys(process.env)) {
		if (!(key in originalEnvironment)) delete process.env[key];
	}
	Object.assign(process.env, originalEnvironment);
});

const BASE = "https://acme.test/api/billing";

describe("resolveCallbackUrl", () => {
	it("keeps the instance base path", () => {
		process.env.NODE_ENV = "production";
		expect(resolveCallbackUrl(BASE)).toBe(
			"https://acme.test/api/billing/payment_intents/callback",
		);
		expect(resolveCallbackUrl(`${BASE}/`)).toBe(
			"https://acme.test/api/billing/payment_intents/callback",
		);
	});

	it("works for a baseURL without a path", () => {
		process.env.NODE_ENV = "production";
		expect(resolveCallbackUrl("https://acme.test")).toBe(
			"https://acme.test/payment_intents/callback",
		);
	});

	it("falls back to SENLY_URL when no baseURL is configured", () => {
		process.env.NODE_ENV = "production";
		process.env.SENLY_URL = "https://env.acme.test/api/billing";
		expect(resolveCallbackUrl(undefined)).toBe(
			"https://env.acme.test/api/billing/payment_intents/callback",
		);
	});

	it("carries the base path onto the tunnel origin in development", () => {
		process.env.NODE_ENV = "development";
		expect(
			resolveCallbackUrl(
				"http://localhost:3000/api/billing",
				"https://t.acme.test",
			),
		).toBe("https://t.acme.test/api/billing/payment_intents/callback");
	});

	it("refuses to build a local callback URL without a tunnel in development", () => {
		process.env.NODE_ENV = "development";
		expect(() => resolveCallbackUrl(BASE, "")).toThrow(
			/the development tunnel is not connected/,
		);
	});

	it("sends callbacks straight to the app when DARAJA_API_URL is a local sandbox", () => {
		process.env.NODE_ENV = "development";
		process.env.DARAJA_API_URL = "http://127.0.0.1:8989";
		expect(
			resolveCallbackUrl(
				"http://localhost:3000/api/billing",
				"https://t.acme.test",
			),
		).toBe("http://localhost:3000/api/billing/payment_intents/callback");
		expect(resolveCallbackUrl("http://localhost:3000/api/billing", "")).toBe(
			"http://localhost:3000/api/billing/payment_intents/callback",
		);
	});
});

describe("resolvePublicBaseUrl", () => {
	it("returns the baseURL unchanged outside development", () => {
		process.env.NODE_ENV = "production";
		expect(resolvePublicBaseUrl(BASE, "https://t.acme.test")).toBe(BASE);
	});

	it("moves the base path onto the tunnel origin in development", () => {
		process.env.NODE_ENV = "development";
		expect(
			resolvePublicBaseUrl(
				"http://localhost:3000/api/billing",
				"https://t.acme.test",
			),
		).toBe("https://t.acme.test/api/billing");
	});

	it("keeps the baseURL in development when no tunnel is connected", () => {
		process.env.NODE_ENV = "development";
		expect(resolvePublicBaseUrl(BASE, undefined)).toBe(BASE);
	});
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
