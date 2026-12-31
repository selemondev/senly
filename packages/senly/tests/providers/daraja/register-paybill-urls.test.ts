import { ApiError } from "@senly/errors";
import { createProviderRegistry } from "@senly/provider";
import {
	daraja,
	PaybillUrlError,
	registerPaybillUrls,
} from "@senly/provider/daraja";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { darajaFixtureEnv } from "@/test-support/daraja";

const BASE = {
	baseURL: "https://shop.example.co.ke",
	basePath: "/api/billing",
	providers: { daraja: daraja() },
};

const calls: Record<string, string>[] = [];
let reply: () => Response;

beforeEach(() => {
	for (const field of Object.values(BASE.providers.daraja.config))
		vi.stubEnv(field.name, "");
	const env = {
		...darajaFixtureEnv(),
		DARAJA_BUSINESS_SHORT_CODE: "600000",
		DARAJA_C2B_ENABLED: "true",
	};
	for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
	calls.length = 0;
	reply = () =>
		Response.json({
			OriginatorCoversationID: "orig_1",
			ResponseCode: "0",
			ResponseDescription: "Success",
		});
	vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
		if (init.method === "GET")
			return Response.json({ access_token: "test-token", expires_in: 3600 });
		if (!url.endsWith("/mpesa/c2b/v2/registerurl"))
			throw new Error("Unexpected Daraja request");
		calls.push(JSON.parse(String(init.body)));
		return reply();
	});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

describe("registerPaybillUrls", () => {
	it("registers both URLs under the app's base path and returns M-PESA's answer", async () => {
		const result = await registerPaybillUrls({
			options: BASE,
			responseType: "Completed",
		});

		const registry = await createProviderRegistry({
			providers: BASE.providers,
			mode: "test",
			baseURL: BASE.baseURL + BASE.basePath,
		});
		const { callbacks } = registry;
		await registry.shutdown();
		const callback = (name: string) =>
			callbacks.find((route) => route.name === name)?.url;
		expect(calls).toEqual([
			{
				ResponseType: "Completed",
				ShortCode: "600000",
				ConfirmationURL: callback("c2bConfirmation"),
				ValidationURL: callback("c2bValidation"),
			},
		]);
		expect(result).toEqual({
			status: "registered",
			short_code: "600000",
			response_type: "Completed",
			base_url: "https://shop.example.co.ke/api/billing",
			confirmation_url: calls[0]?.ConfirmationURL,
			validation_url: calls[0]?.ValidationURL,
			response_code: "0",
			response_description: "Success",
		});
	});

	it("sends the Cancelled response type when asked", async () => {
		await registerPaybillUrls({
			options: BASE,
			responseType: "Cancelled",
		});

		expect(calls[0]?.ResponseType).toBe("Cancelled");
	});

	it("reports a repeat registration as already registered", async () => {
		reply = () =>
			Response.json(
				{
					errorCode: "500.003.1001",
					errorMessage: "Urls are already registered",
				},
				{ status: 500 },
			);
		const result = await registerPaybillUrls({
			options: BASE,
			responseType: "Completed",
		});
		expect(result).toMatchObject({
			status: "already_registered",
			short_code: "600000",
			response_code: null,
			response_description: null,
		});
	});

	it("passes any other Daraja error on", async () => {
		reply = () =>
			Response.json(
				{ errorCode: "400.003.01", errorMessage: "Invalid Access Token" },
				{ status: 401 },
			);
		const result = registerPaybillUrls({
			options: BASE,
			responseType: "Completed",
		});
		await expect(result).rejects.toBeInstanceOf(ApiError);
		await expect(result).rejects.toMatchObject({
			errorCode: "invalid_access_token",
			statusCode: 401,
		});
	});

	it.each([
		["a localhost address", { baseURL: "https://localhost:3000" }],
		["a loopback address", { baseURL: "https://127.0.0.1:3000" }],
		["an http address", { baseURL: "http://shop.example.co.ke" }],
	])("refuses %s and names the address", async (_name, options) => {
		await expect(
			registerPaybillUrls({
				options: { ...BASE, ...options },
				responseType: "Completed",
			}),
		).rejects.toThrow(PaybillUrlError);
		expect(calls).toHaveLength(0);
	});
});
