import { ApiError } from "@senly/errors";
import { flushRuntimeLogs, initRuntimeLogger } from "@senly/logger";
import { subscribeToLogs } from "@senly/logger/stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createPaymentEndpoint } from "@/core/api";
import { toPaymentEndpoints } from "@/core/api/payment-endpoints";
import { createPaymentContext } from "@/core/context/create-payment-context";
import { createSenlyEndpoint } from "@/core/init";
import { initSenly } from "@/core/init/base";
import { defineSenlyPlugin } from "@/core/plugins";
import { collectPluginGraph } from "@/core/plugins/collect";
import { linkPlugins } from "@/core/plugins/link";
import { initializeRedis, resetRedis } from "@/core/redis";
import { createRateLimiters } from "@/core/redis/rate-limit";
import type { PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import type { RedisClient } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";

const SAFARICOM_IP = "196.201.214.200";
const CLIENT_A = "203.0.113.1";
const CLIENT_B = "203.0.113.2";
// A valid create body, so the customer route reaches its limiter.
const CUSTOMER = { email: "customer@example.com" };

type Consumed = { key: string; maxRequests: number; windowSeconds: number };

const installCountingRedis = () => {
	const consumed: Consumed[] = [];
	const counts = new Map<string, number>();
	const client = {
		async consume(key: string, maxRequests: number, windowSeconds: number) {
			consumed.push({ key, maxRequests, windowSeconds });
			const count = (counts.get(key) ?? 0) + 1;
			counts.set(key, count);
			return {
				admitted: count <= maxRequests,
				count: Math.min(count, maxRequests),
				remaining: Math.max(0, maxRequests - count),
				reset: Date.now() + windowSeconds * 1000,
			};
		},
	} as unknown as RedisClient;
	initializeRedis(client);
	return consumed;
};

const baseOptions = (extra: Partial<SenlyOptions>) =>
	({
		database: {},
		redis: {},
		secret: "whsec_test",
		...extra,
	}) as unknown as SenlyOptions;

// Actions of the warnings the instance logger received, reset per test.
let warnings: string[] = [];

const fakeContext = (
	options: SenlyOptions,
	pluginNamespaces: Record<string, unknown> = {},
) =>
	({
		appName: "Senly",
		options: {
			...options,
			baseURL: "http://localhost",
			version: options.version ?? DEFAULT_VERSION,
		},
		baseURL: "http://localhost/api/billing",
		pluginNamespaces,
		adapter: {},
		logger: {
			logWarning(_message: string, fields?: { action?: string }) {
				warnings.push(fields?.action ?? "");
			},
		},
		runtimeEvents: { emit() {}, subscribe() {} },
	}) as unknown as PaymentContext;

const startSenly = (
	options: SenlyOptions,
	pluginNamespaces: Record<string, unknown> = {},
) => initSenly(options, async () => fakeContext(options, pluginNamespaces));

const post = (
	senly: ReturnType<typeof startSenly>,
	path: string,
	clientIp?: string,
) =>
	senly.handler(
		new Request(`http://localhost/api/billing${path}`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				...(clientIp ? { "x-real-ip": clientIp } : {}),
			},
			body: JSON.stringify(CUSTOMER),
		}),
	);

const probeRoutes = (options: SenlyOptions) => ({
	probe: {
		probe: createPaymentEndpoint(
			"/probe",
			{ method: "POST", use: [createRateLimiters(options).create] },
			async () => ({ ok: true }),
		),
	},
});

const ONE_CREATE_PER_MINUTE = {
	limits: { create: { maxRequests: 1, windowSeconds: 60 } },
};

describe("instance rate limiting", () => {
	const savedStudio = process.env.SENLY_STUDIO;
	let consumed: Consumed[];

	beforeEach(() => {
		// Skips boot-time environment validation, which these tests do not exercise.
		process.env.SENLY_STUDIO = "1";
		consumed = installCountingRedis();
		warnings = [];
	});

	afterEach(() => {
		resetRedis();
		if (savedStudio === undefined) delete process.env.SENLY_STUDIO;
		else process.env.SENLY_STUDIO = savedStudio;
	});

	it("gives each client IP its own bucket", async () => {
		const options = baseOptions({
			trustedIpHeaders: ["x-real-ip"],
			rateLimit: ONE_CREATE_PER_MINUTE,
		});
		const senly = startSenly(options, probeRoutes(options));

		expect((await post(senly, "/probe", CLIENT_A)).status).toBe(200);
		expect((await post(senly, "/probe", CLIENT_B)).status).toBe(200);
		expect((await post(senly, "/probe", CLIENT_A)).status).toBe(429);
		expect(consumed.map((entry) => entry.key)).toEqual([
			`rl:create:${CLIENT_A}`,
			`rl:create:${CLIENT_B}`,
			`rl:create:${CLIENT_A}`,
		]);
	});

	it("shares one bucket when the client IP cannot be resolved", async () => {
		const options = baseOptions({
			trustedIpHeaders: [],
			rateLimit: ONE_CREATE_PER_MINUTE,
		});
		const senly = startSenly(options, probeRoutes(options));

		expect((await post(senly, "/probe", CLIENT_A)).status).toBe(200);
		expect((await post(senly, "/probe", CLIENT_B)).status).toBe(429);
		expect(consumed.map((entry) => entry.key)).toEqual([
			"rl:create",
			"rl:create",
		]);
	});

	it("counts an IPv6 client by its /64, since hosts rotate addresses inside it", async () => {
		const options = baseOptions({
			trustedIpHeaders: ["x-real-ip"],
			rateLimit: ONE_CREATE_PER_MINUTE,
		});
		const senly = startSenly(options, probeRoutes(options));

		expect((await post(senly, "/probe", "2001:db8:1:2::a")).status).toBe(200);
		expect(
			(await post(senly, "/probe", "2001:0DB8:0001:0002:ffff:0:0:b")).status,
		).toBe(429);
		expect((await post(senly, "/probe", "2001:db8:1:3::a")).status).toBe(200);
		expect(consumed.map((entry) => entry.key)).toEqual([
			"rl:create:2001:db8:1:2::/64",
			"rl:create:2001:db8:1:2::/64",
			"rl:create:2001:db8:1:3::/64",
		]);
	});

	it("counts an IPv4-mapped IPv6 client as its IPv4 address", async () => {
		const options = baseOptions({
			trustedIpHeaders: ["x-real-ip"],
			rateLimit: ONE_CREATE_PER_MINUTE,
		});
		const senly = startSenly(options, probeRoutes(options));

		expect((await post(senly, "/probe", `::ffff:${CLIENT_A}`)).status).toBe(
			200,
		);
		expect((await post(senly, "/probe", CLIENT_A)).status).toBe(429);
		expect(consumed.map((entry) => entry.key)).toEqual([
			`rl:create:${CLIENT_A}`,
			`rl:create:${CLIENT_A}`,
		]);
	});

	it("warns once when trusted headers yield no usable client IP", async () => {
		const options = baseOptions({ trustedIpHeaders: ["x-real-ip"] });
		const senly = startSenly(options, probeRoutes(options));

		await post(senly, "/probe", "not-an-ip");
		await post(senly, "/probe");
		await post(senly, "/probe", CLIENT_A);
		expect(consumed.map((entry) => entry.key)).toEqual([
			"rl:create",
			"rl:create",
			`rl:create:${CLIENT_A}`,
		]);
		expect(warnings).toEqual(["rate_limit.client_ip_missing"]);

		const other = startSenly(options, probeRoutes(options));
		await post(other, "/probe");
		expect(warnings).toEqual([
			"rate_limit.client_ip_missing",
			"rate_limit.client_ip_missing",
		]);
	});

	it("tells a rejected HTTP caller its limit and when to retry", async () => {
		const options = baseOptions({
			trustedIpHeaders: ["x-real-ip"],
			rateLimit: ONE_CREATE_PER_MINUTE,
		});
		const senly = startSenly(options, probeRoutes(options));

		await post(senly, "/probe", CLIENT_A);
		const nowSeconds = Math.floor(Date.now() / 1000);
		const rejected = await post(senly, "/probe", CLIENT_A);

		expect(rejected.status).toBe(429);
		expect(rejected.headers.get("X-RateLimit-Limit")).toBe("1");
		expect(rejected.headers.get("X-RateLimit-Remaining")).toBe("0");
		const reset = Number(rejected.headers.get("X-RateLimit-Reset"));
		expect(reset).toBeGreaterThanOrEqual(nowSeconds + 59);
		expect(reset).toBeLessThanOrEqual(nowSeconds + 61);
		const retryAfter = Number(rejected.headers.get("Retry-After"));
		expect(retryAfter).toBeGreaterThanOrEqual(1);
		expect(retryAfter).toBeLessThanOrEqual(61);
		expect(await rejected.json()).toMatchObject({
			error: { code: "RATE_LIMIT_EXCEEDED", status: 429 },
		});
	});

	it("never limits or labels in-process calls", async () => {
		const options = baseOptions({ rateLimit: ONE_CREATE_PER_MINUTE });
		const api = toPaymentEndpoints(
			probeRoutes(options).probe,
			fakeContext(options),
		);

		for (let call = 0; call < 3; call += 1) {
			const result = (await api.probe({ returnHeaders: true } as never)) as {
				headers: Headers;
				response: unknown;
			};
			expect(result.response).toEqual({ ok: true });
			expect(result.headers.get("X-RateLimit-Limit")).toBeNull();
		}
		expect(consumed).toEqual([]);
	});

	it("applies configured limits to the HTTP API and keeps defaults elsewhere", async () => {
		const senly = startSenly(
			baseOptions({
				trustedIpHeaders: [],
				rateLimit: {
					limits: { create: { maxRequests: 1, windowSeconds: 30 } },
				},
			}),
		);

		await post(senly, "/customers");
		const rejected = await post(senly, "/customers");
		expect(rejected.status).toBe(429);
		expect(consumed[0]).toEqual({
			key: "rl:create",
			maxRequests: 1,
			windowSeconds: 30,
		});

		const probe = createRateLimiters(
			baseOptions({ rateLimit: ONE_CREATE_PER_MINUTE }),
		);
		const readSenly = startSenly(baseOptions({ trustedIpHeaders: [] }), {
			probe: {
				read: createPaymentEndpoint(
					"/probe-read",
					{ method: "POST", use: [probe.read] },
					async () => ({ ok: true }),
				),
			},
		});
		const read = await post(readSenly, "/probe-read");
		expect(read.headers.get("X-RateLimit-Limit")).toBe("500");
	});

	it("turns the limiter off when rateLimit.enabled is false", async () => {
		const options = baseOptions({
			trustedIpHeaders: ["x-real-ip"],
			rateLimit: { ...ONE_CREATE_PER_MINUTE, enabled: false },
		});
		const senly = startSenly(options, probeRoutes(options));

		for (let call = 0; call < 3; call += 1) {
			const response = await post(senly, "/probe", CLIENT_A);
			expect(response.status).toBe(200);
			expect(response.headers.get("X-RateLimit-Limit")).toBeNull();
		}
		expect(consumed).toEqual([]);
	});

	it("does not rate limit provider callbacks", async () => {
		const senly = startSenly(
			baseOptions({
				trustedIpHeaders: ["x-real-ip"],
				rateLimit: ONE_CREATE_PER_MINUTE,
			}),
		);
		const api = senly.$api;
		// Callbacks are SERVER_ONLY, so the merchant's route forwards the provider's
		// request in-process; that request is what the limiter would key on.
		const forwarded = () =>
			({
				request: new Request("http://localhost/api/billing/callback", {
					method: "POST",
					headers: { "x-real-ip": SAFARICOM_IP },
				}),
				body: CUSTOMER,
			}) as never;
		const statusOf = (call: Promise<unknown>) =>
			call.then(
				() => 200,
				(error: unknown) =>
					error instanceof ApiError ? Number(error.statusCode) : 500,
			);

		for (const callback of [
			api.paymentIntents.callback,
			api.providers.daraja.c2b.validation,
			api.providers.daraja.c2b.confirmation,
		]) {
			await statusOf(callback(forwarded()));
			expect(await statusOf(callback(forwarded()))).not.toBe(429);
		}
		expect(consumed).toEqual([]);

		await statusOf(api.customers.create(forwarded()));
		expect(await statusOf(api.customers.create(forwarded()))).toBe(429);
	});

	it("keys plugin limits by client IP", async () => {
		const options = baseOptions({ trustedIpHeaders: ["x-real-ip"] });
		const context = fakeContext(options);
		const plugin = defineSenlyPlugin({
			id: "limited",
			endpoints: (pluginCtx) => ({
				ping: createSenlyEndpoint(
					"/limited/ping",
					{
						method: "POST",
						metadata: { scope: "http" },
						use: [pluginCtx.rateLimit({ max: 1, window: 60 })],
					},
					async () => ({ ok: true }),
				),
			}),
		});
		const [resolved] = linkPlugins(
			context,
			collectPluginGraph([plugin]),
			new Map(),
		);
		const senly = startSenly(options, {
			[resolved!.namespace]: resolved!.endpoints,
		});

		expect((await post(senly, "/limited/ping", CLIENT_A)).status).toBe(200);
		expect((await post(senly, "/limited/ping", CLIENT_B)).status).toBe(200);
		expect((await post(senly, "/limited/ping", CLIENT_A)).status).toBe(429);
		expect(consumed.map((entry) => entry.key)).toEqual([
			`rl:plugin:limited:${CLIENT_A}`,
			`rl:plugin:limited:${CLIENT_B}`,
			`rl:plugin:limited:${CLIENT_A}`,
		]);
	});
});

describe("rate limit startup checks", () => {
	const sharedBucketWarnings = async (options: SenlyOptions) => {
		await initRuntimeLogger("rate-limit-test", { silent: true });
		const actions: string[] = [];
		const unsubscribe = subscribeToLogs((event) => {
			actions.push(event.action ?? "");
		});
		try {
			await createPaymentContext({} as never, options);
			await flushRuntimeLogs();
		} finally {
			unsubscribe();
		}
		return actions.filter((action) => action === "rate_limit.shared_bucket");
	};

	it("warns once per instance when no client IP header is trusted", async () => {
		expect(await sharedBucketWarnings(baseOptions({}))).toHaveLength(1);
	});

	it("stays quiet when a client IP header is trusted or limiting is off", async () => {
		expect(
			await sharedBucketWarnings(
				baseOptions({ trustedIpHeaders: ["x-real-ip"] }),
			),
		).toHaveLength(0);
		expect(
			await sharedBucketWarnings(
				baseOptions({ rateLimit: { enabled: false } }),
			),
		).toHaveLength(0);
	});

	it.each([
		[{ maxRequests: 0, windowSeconds: 60 }, "maxRequests"],
		[{ maxRequests: 1.5, windowSeconds: 60 }, "maxRequests"],
		[{ maxRequests: 10, windowSeconds: -1 }, "windowSeconds"],
		[{ maxRequests: 10, windowSeconds: Number.NaN }, "windowSeconds"],
	])("rejects a non-positive-integer limit %o", async (limit, field) => {
		await expect(
			createPaymentContext(
				{} as never,
				baseOptions({ rateLimit: { limits: { read: limit } } }),
			),
		).rejects.toThrow(`rateLimit.limits.read.${field}`);
	});

	it("rejects a limit for an unknown category instead of ignoring it", async () => {
		const limits = { reads: { maxRequests: 10, windowSeconds: 60 } };
		await expect(
			createPaymentContext(
				{} as never,
				baseOptions({ rateLimit: { limits } as never }),
			),
		).rejects.toThrow("Unknown rateLimit.limits category 'reads'");
	});
});
