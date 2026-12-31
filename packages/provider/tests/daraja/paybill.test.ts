import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
	DARAJA_PROVIDER_ID,
	daraja,
	PaybillUrlError,
	paybillBaseURL,
	registerPaybillUrls,
} from "../../src/daraja";
import {
	parseB2CResult,
	parseC2BCallbackBody,
	parseStkCallbackBody,
} from "../../src/daraja/api/contracts";
import { createProviderRegistry } from "../../src/registry";

const baseURL = "https://shop.example.co.ke";
const options = {
	baseURL,
	basePath: "/billing",
	providers: { mobile: daraja() },
};
const input = { options, responseType: "Cancelled" as const };
const env = {
	DARAJA_BUSINESS_SHORT_CODE: "600000",
	DARAJA_CONSUMER_KEY: "key",
	DARAJA_CONSUMER_SECRET: "secret",
	DARAJA_PASS_KEY: "pass",
	DARAJA_CALLBACK_TOKEN_SECRET: "test-secret-for-shop-daraja-callbacks",
	DARAJA_C2B_ENABLED: "true",
};
const body = {
	TransactionType: "Pay Bill",
	TransID: "RKL51ZDR4F",
	TransTime: "20230325143120",
	TransAmount: "5.05",
	BusinessShortCode: "600000",
	BillRefNumber: "INV-42",
	InvoiceNumber: "",
	OrgAccountBalance: "25.00",
	ThirdPartyTransID: "",
	MSISDN: "2547 ***** 126",
	FirstName: "NICHOLAS",
};
const connect = () =>
	options.providers.mobile.connect({ key: "mobile", baseURL, mode: "test" });
let reply: () => Response;
const submissions: Record<string, string>[] = [];
beforeEach(() => {
	for (const key of Object.values(options.providers.mobile.config))
		vi.stubEnv(key.name, "");
	for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
	submissions.length = 0;
	reply = () =>
		Response.json({
			OriginatorCoversationID: "origin-1",
			ResponseCode: "0",
			ResponseDescription: "Success",
		});
	vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
		if (init.method === "GET")
			return Response.json({ access_token: "mock", expires_in: 3600 });
		submissions.push({ url, ...JSON.parse(String(init.body)) });
		return reply();
	});
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

test("paybill URLs preserve internal slashes and trim only the path boundaries", () => {
	const path = "payments" + "/".repeat(262_144) + "notify";
	expect(paybillBaseURL({ baseURL, basePath: "///" + path + "///" })).toBe(
		baseURL + "/" + path,
	);
	expect(paybillBaseURL({ baseURL, basePath: "///" })).toBe(baseURL + "/");
});

test("paybill routes are opt-in, paybill-only and require verified account and source", async () => {
	vi.stubEnv("DARAJA_C2B_ENABLED", "false");
	expect((await connect()).callbacks.map((c) => c.name)).toEqual([
		"stk",
		"reversal",
	]);
	await expect(registerPaybillUrls(input)).rejects.toThrow(PaybillUrlError);
	vi.stubEnv("DARAJA_C2B_ENABLED", "yes");
	await expect(connect()).rejects.toThrow("DARAJA_C2B_ENABLED");
	vi.stubEnv("DARAJA_C2B_ENABLED", "true");
	vi.stubEnv("DARAJA_TRANSACTION_TYPE", "till");
	vi.stubEnv("DARAJA_TILL_NUMBER", "123456");
	await expect(connect()).rejects.toThrow("paybill");
	expect(submissions).toHaveLength(0);
});

test("a confirmation is a repeatable seen transfer without payer details or proof of finality", async () => {
	const provider = await connect();
	const confirmation = provider.callbacks.find(
		(c) => c.name === "c2bConfirmation",
	)!;
	const validation = provider.callbacks.find(
		(c) => c.name === "c2bValidation",
	)!;
	if (validation.relay.delivery !== "validation")
		throw new Error("Expected a synchronous decision.");
	expect(validation.relay.allowedIps).toContain("196.201.214.200");
	expect(JSON.parse(validation.relay.rejectionBody!).ResultDesc).toBe(
		"Rejected",
	);
	const request = (
		changes: Partial<typeof body> = {},
		sourceIp = "196.201.214.200",
	) => ({
		query: new URLSearchParams(),
		headers: new Headers(),
		sourceIp,
		body: new TextEncoder().encode(JSON.stringify({ ...body, ...changes })),
		receivedAt: new Date(),
	});
	const signal = new AbortController().signal;
	const validated = await validation.dispatch(
		request({ TransAmount: "5.00" }),
		signal,
	);
	if (validated.type !== "validation") throw new Error("Validation refused");
	expect(await validated.response.json()).toEqual({
		ResultCode: "0",
		ResultDesc: "Accepted",
	});
	for (const route of [validation, confirmation]) {
		for (const malformed of [
			request({}, "192.0.2.4"),
			request({ BusinessShortCode: "600001" }),
			request({ TransTime: "20230230143120" }),
			request({ TransAmount: "1.123" }),
			request({ TransID: "" }),
			request({ BillRefNumber: "" }),
			request({ TransactionType: "Buy Goods" }),
		]) {
			expect(await route.dispatch(malformed, signal)).toEqual({
				type: "untrusted",
			});
		}
	}
	for (const sourceIp of ["196.201.214.200", "196.201.214.206"]) {
		const event = await confirmation.dispatch(request({}, sourceIp), signal);
		if (event.type !== "event") throw new Error("Confirmation refused");
		expect(event.eventId).toBe(body.TransID);
		expect(event.reference).toBeUndefined();
		expect(event.facts).toEqual([
			{
				type: "transfer",
				network: "mpesa",
				asset: "KES",
				trust: "seen",
				receipt: body.TransID,
				transactionId: body.TransID,
				reference: "INV-42",
				account: "600000",
				value: { currency: "KES", baseUnits: 505n, decimals: 2 },
				occurredAt: new Date("2023-03-25T11:31:20Z"),
			},
		]);
	}
});
test("registration uses exactly the connected routes for the configured key and base path", async () => {
	expect(DARAJA_PROVIDER_ID).toBe(options.providers.mobile.id);
	const result = await registerPaybillUrls(input);
	const registry = await createProviderRegistry({
		providers: options.providers,
		mode: "test",
		baseURL: baseURL + "/billing",
	});
	const callback = (name: string) =>
		registry.callbacks.find((route) => route.name === name)?.url;
	await registry.shutdown();
	expect(result).toEqual({
		status: "registered",
		short_code: "600000",
		response_type: "Cancelled",
		base_url: baseURL + "/billing",
		confirmation_url: callback("c2bConfirmation"),
		validation_url: callback("c2bValidation"),
		response_code: "0",
		response_description: "Success",
	});
	expect(submissions).toEqual([
		{
			url: "https://sandbox.safaricom.co.ke/mpesa/c2b/v2/registerurl",
			ShortCode: "600000",
			ResponseType: "Cancelled",
			ConfirmationURL: result.confirmation_url,
			ValidationURL: result.validation_url,
		},
	]);
	expect(paybillBaseURL({ ...options, baseURL: baseURL + "/configured" })).toBe(
		baseURL + "/configured",
	);
	reply = () =>
		Response.json(
			{
				errorCode: "500.003.1001",
				errorMessage: "URLs are already registered",
			},
			{ status: 500 },
		);
	expect(await registerPaybillUrls(input)).toMatchObject({
		status: "already_registered",
		response_code: null,
		response_description: null,
	});
	reply = () =>
		Response.json({
			OriginatorCoversationID: "origin-2",
			ResponseCode: "1",
			ResponseDescription: "Declined",
		});
	await expect(registerPaybillUrls(input)).rejects.toThrow();
});
test("registration matches both active tunnel URLs and preserves the local app address", async () => {
	const registry = await createProviderRegistry({
		providers: options.providers,
		mode: "test",
		baseURL: baseURL + "/billing",
	});
	const { callbacks } = registry;
	await registry.shutdown();
	const local = {
		...input,
		options: { ...options, baseURL: "http://localhost:3000" },
	};
	await expect(
		registerPaybillUrls({
			...local,
			callbacks: callbacks.filter((route) => route.name !== "c2bValidation"),
		}),
	).rejects.toThrow(PaybillUrlError);
	expect(submissions).toHaveLength(0);
	const result = await registerPaybillUrls({ ...local, callbacks });
	expect(result.base_url).toBe("http://localhost:3000/billing");
	expect(result.validation_url).toBe(
		callbacks.find((route) => route.name === "c2bValidation")?.url,
	);
	expect(result.confirmation_url).toBe(
		callbacks.find((route) => route.name === "c2bConfirmation")?.url,
	);
});
test("live registration preserves the unscoped default merchant paths", async () => {
	const result = await registerPaybillUrls({
		...input,
		options: { ...options, mode: "live" },
	});
	expect(result.validation_url).toBe(
		baseURL + "/billing/providers/mobile/c2b/validation",
	);
});
test("registration rejects ambiguous providers, private endpoints and inactive routes before dispatch", async () => {
	for (const baseURL of [
		"http://shop.example",
		"https://shop.localhost",
		"https://127.0.0.1",
		"https://[::1]",
		"https://10.0.0.1",
		"https://user:pass@shop.example",
		"https://shop.example/?access=123",
	]) {
		await expect(
			registerPaybillUrls({ ...input, options: { ...options, baseURL } }),
		).rejects.toThrow(PaybillUrlError);
	}
	const invalid: Record<string, ReturnType<typeof daraja>>[] = [
		{},
		{ one: daraja(), two: daraja() },
		{
			mobile: {
				...options.providers.mobile,
				async connect(connection) {
					const bound = await options.providers.mobile.connect(connection);
					return {
						...bound,
						callbacks: bound.callbacks.filter(
							(route) => route.type !== "validation",
						),
					};
				},
			},
		},
	];
	for (const providers of invalid) {
		await expect(
			registerPaybillUrls({ ...input, options: { ...options, providers } }),
		).rejects.toThrow(PaybillUrlError);
	}
	expect(submissions).toEqual([]);
});
test("all decimal callback amounts retain each minor unit up to the safe integer limit", () => {
	const amount = "90071992547409.90";
	const expected = 9007199254740990;
	expect(
		parseC2BCallbackBody({ ...body, TransAmount: amount }).transaction_amount,
	).toBe(expected);
	expect(
		parseStkCallbackBody({
			Body: {
				stkCallback: {
					MerchantRequestID: "merchant",
					CheckoutRequestID: "checkout",
					ResultCode: 0,
					ResultDesc: "OK",
					CallbackMetadata: { Item: [{ Name: "Amount", Value: amount }] },
				},
			},
		}).amount,
	).toBe(expected);
	expect(
		parseB2CResult({
			Result: {
				OriginatorConversationID: "origin",
				ConversationID: "conversation",
				ResultType: 0,
				ResultCode: 0,
				ResultDesc: "OK",
				ResultParameters: {
					ResultParameter: [{ Key: "TransactionAmount", Value: amount }],
				},
			},
		}).amount,
	).toBe(expected);
});
