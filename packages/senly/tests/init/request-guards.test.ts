import { API_ERROR_GUIDANCE } from "@senly/errors";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { initSenly } from "@/core/init/base";
import type { PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { RedisClient } from "@/core/types/redis";
import { type Fake, partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

const CALLBACK_URL = "https://acme.test/api/billing/payment_intents/callback";
const DISCOUNT_URL =
	"https://acme.test/api/billing/checkout/sessions/public/cs_tok_1/discount";
const ONE_MB = 1024 * 1024;

const neverInit = () => new Promise<never>(() => {});

const startSenly = (
	options: Partial<SenlyOptions>,
	context: Fake<PaymentContext>,
) => {
	const calls: string[] = [];
	const counts = new Map<string, number>();
	const redis = partialFake<RedisClient>({
		async get() {
			calls.push("redis.get");
			return null;
		},
		async set() {
			calls.push("redis.set");
		},
		async consume(key: string, maxRequests: number) {
			calls.push("redis.consume");
			const count = (counts.get(key) ?? 0) + 1;
			counts.set(key, count);
			return {
				admitted: count <= maxRequests,
				count,
				remaining: Math.max(0, maxRequests - count),
				reset: Date.now() + 60_000,
			};
		},
	});
	const fullOptions: SenlyOptions = {
		version: "2026-11-26",
		database: partialFake<SenlyOptions["database"]>({}),
		redis,
		trustedIpHeaders: ["x-real-ip"],
		...options,
	};
	const internalAdapter = new Proxy(
		partialFake<PaymentContext["internalAdapter"]>({}),
		{
			get: (_target, method) => async () => {
				calls.push(String(method));
				return null;
			},
		},
	);
	const ctx = partialFake<PaymentContext>({
		options: { ...fullOptions },
		pluginNamespaces: {},
		paymentRegistry: createTestPaymentRegistry(),
		adapter: {},
		internalAdapter,
		runtimeEvents: { emit: <T>(event: T) => event },
		logger: { info() {}, warn() {}, error() {}, logWarning() {} },
		...context,
	});
	return {
		senly: initSenly(fullOptions, async () => ctx),
		ctx,
		calls,
	};
};

const streamOf = (bytes: number, onPull?: () => void) => {
	let sent = 0;
	return new ReadableStream<Uint8Array>({
		pull(controller) {
			onPull?.();
			if (sent >= bytes) {
				controller.close();
				return;
			}
			const size = Math.min(64 * 1024, bytes - sent);
			controller.enqueue(new Uint8Array(size).fill(0x20));
			sent += size;
		},
	});
};

// SAFETY: `duplex` is required by fetch for a streamed body but missing from the RequestInit type.
const callbackRequest = (
	body: BodyInit,
	headers: Record<string, string> = {},
	url = CALLBACK_URL,
) =>
	new Request(url, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			"x-real-ip": "203.0.113.7",
			...headers,
		},
		body,
		duplex: "half",
	} as RequestInit);

describe("callback base URL outside development and test", () => {
	const savedStudio = process.env.SENLY_STUDIO;

	beforeEach(() => {
		delete process.env.SENLY_STUDIO;
		vi.stubEnv("DARAJA_CONSUMER_KEY", "key");
		vi.stubEnv("DARAJA_CONSUMER_SECRET", "secret");
		vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "600123");
		vi.stubEnv("DARAJA_PASS_KEY", "pass");
		vi.stubEnv(
			"SENLY_SECRET",
			"whsec_MfKQ9r8GKYqrTwjUPD8ILPZIjRSB9AYP6x6BH4KW8n0",
		);
		for (const name of [
			"TEST",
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

	const options: SenlyOptions = {
		version: "2026-11-26",
		database: partialFake<SenlyOptions["database"]>({}),
		redis: partialFake<RedisClient>({}),
		trustedIpHeaders: ["x-real-ip"],
	};

	test.each(["staging", undefined])(
		"refuses to start with NODE_ENV=%s and no baseURL or SENLY_URL",
		(nodeEnv) => {
			vi.stubEnv("NODE_ENV", nodeEnv);
			expect(() => initSenly(options, neverInit)).toThrow(
				"Set baseURL in createSenly options or the SENLY_URL environment variable",
			);
		},
	);

	test("refuses to start with NODE_ENV=staging and TEST=1 and no baseURL", () => {
		vi.stubEnv("NODE_ENV", "staging");
		vi.stubEnv("TEST", "1");
		expect(() => initSenly(options, neverInit)).toThrow(
			"Set baseURL in createSenly options or the SENLY_URL environment variable",
		);
	});

	test("starts with NODE_ENV=staging when baseURL or SENLY_URL is set", () => {
		vi.stubEnv("NODE_ENV", "staging");
		expect(() =>
			initSenly({ ...options, baseURL: "https://acme.test" }, neverInit),
		).not.toThrow();
		vi.stubEnv("SENLY_URL", "https://acme.test");
		expect(() => initSenly(options, neverInit)).not.toThrow();
	});

	test.each(["development", "test"])(
		"starts with NODE_ENV=%s and no baseURL",
		(nodeEnv) => {
			vi.stubEnv("NODE_ENV", nodeEnv);
			expect(() => initSenly(options, neverInit)).not.toThrow();
		},
	);

	test("keeps the start-time NODE_ENV decision when NODE_ENV changes after start", async () => {
		vi.stubEnv("NODE_ENV", "test");
		const { senly, ctx } = startSenly(
			{ baseURL: undefined },
			{
				baseURL: "",
				options: {
					baseURL: undefined,
					basePath: "/api/billing",
				},
			},
		);
		vi.stubEnv("NODE_ENV", "staging");
		vi.stubEnv("TEST", "1");

		await senly.handler(new Request("http://localhost:3000/api/billing/ok"));
		expect(ctx.baseURL).toBe("http://localhost:3000/api/billing");
	});

	test("derives the base URL from the request with NODE_ENV=test", async () => {
		vi.stubEnv("NODE_ENV", "test");
		const { senly, ctx } = startSenly(
			{ baseURL: undefined },
			{
				baseURL: "",
				options: {
					baseURL: undefined,
					basePath: "/api/billing",
				},
			},
		);

		await senly.handler(new Request("http://localhost:3000/api/billing/ok"));
		expect(ctx.baseURL).toBe("http://localhost:3000/api/billing");
	});
});

describe("request body cap", () => {
	const savedStudio = process.env.SENLY_STUDIO;

	beforeEach(() => {
		process.env.SENLY_STUDIO = "1";
		vi.stubEnv(
			"SENLY_SECRET",
			"whsec_MfKQ9r8GKYqrTwjUPD8ILPZIjRSB9AYP6x6BH4KW8n0",
		);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		if (savedStudio === undefined) delete process.env.SENLY_STUDIO;
		else process.env.SENLY_STUDIO = savedStudio;
	});

	const start = () =>
		startSenly(
			{},
			{
				baseURL: "https://acme.test/api/billing",
				options: {
					baseURL: "https://acme.test",
					basePath: "/api/billing",
					trustedIpHeaders: ["x-real-ip"],
				},
			},
		);

	const expectTooLarge = async (response: Response) => {
		expect(response.status).toBe(413);
		expect(response.headers.get("X-Request-Id")).toMatch(/^req_/);
		expect(await response.json()).toMatchObject({
			error: {
				type: "invalid_request_error",
				code: "REQUEST_BODY_TOO_LARGE",
				status: 413,
				request_id: response.headers.get("X-Request-Id"),
				action: API_ERROR_GUIDANCE.REQUEST_BODY_TOO_LARGE?.action,
				agent: {
					retry: "none",
					needs_customer: false,
					instruction:
						"Do not resend this body; send a body under 1 MB, or upload files through POST /benefits/:id/files.",
				},
			},
		});
	};

	test("answers 413 from Content-Length without reading the body", async () => {
		const { senly, ctx, calls } = start();
		let pulls = 0;
		const response = await senly.handler(
			callbackRequest(
				streamOf(2 * ONE_MB, () => {
					pulls += 1;
				}),
				{ "content-length": String(2 * ONE_MB) },
			),
		);

		await expectTooLarge(response);
		expect(pulls).toBeLessThanOrEqual(1);
		expect(calls).toEqual([]);
		expect(ctx.options.baseURL).toBe("https://acme.test");
	});

	test("answers 413 when a chunked body passes 1 MB", async () => {
		const { senly, calls } = start();
		const response = await senly.handler(callbackRequest(streamOf(ONE_MB + 1)));

		await expectTooLarge(response);
		expect(calls).toEqual([]);
	});

	test("answers 413 when Content-Length understates the body", async () => {
		const { senly, calls } = start();
		const response = await senly.handler(
			callbackRequest(streamOf(ONE_MB + 1), { "content-length": "2" }),
		);

		await expectTooLarge(response);
		expect(calls).toEqual([]);
	});

	test("passes a body of exactly 1 MB to the route", async () => {
		const { senly } = start();
		const padded = `{"a":"${" ".repeat(ONE_MB - 8)}"}`;
		expect(new TextEncoder().encode(padded).byteLength).toBe(ONE_MB);

		const response = await senly.handler(
			callbackRequest(padded, {}, DISCOUNT_URL),
		);

		expect(response.status).not.toBe(413);
	});

	test("hands a buffered chunked body to the JSON parser", async () => {
		const { senly } = start();
		const response = await senly.handler(
			callbackRequest(streamOf(10), {}, DISCOUNT_URL),
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			error: { type: "invalid_request_error", code: "INVALID_JSON" },
		});
	});
});
