import { setTimeout as delay } from "node:timers/promises";

import { rateLimitGuidance } from "@senly/errors";
import { flushRuntimeLogs, initRuntimeLogger } from "@senly/logger";
import { subscribeToLogs } from "@senly/logger/stream";
import type { EndpointOptions } from "better-call";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createPaymentEndpoint } from "@/core/api";
import { toPaymentEndpoints } from "@/core/api/payment-endpoints";
import { createPaymentContext } from "@/core/context/create-payment-context";
import { createSenlyEndpoint } from "@/core/init";
import { initSenly } from "@/core/init/base";
import { defineSenlyPlugin } from "@/core/plugins";
import { collectPluginGraph } from "@/core/plugins/collect";
import { linkPlugins } from "@/core/plugins/link";
import type { SenlyPluginEndpointTree } from "@/core/plugins/types";
import { initializeRedis, resetRedis } from "@/core/redis";
import { createRateLimiters } from "@/core/redis/rate-limit";
import {
	RATE_LIMIT_REDIS_RETRY_MS,
	RATE_LIMIT_REDIS_TIMEOUT_MS,
} from "@/core/redis/store";
import { createRuntimeEvents } from "@/core/runtime/events";
import { tunnelEventsToken } from "@/core/security/instance-key";
import type { PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import type { RedisClient } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { createPaybillRegistry } from "@/test-support/daraja";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

const SAFARICOM_IP = "196.201.214.200";
const CLIENT_A = "203.0.113.1";
const CLIENT_B = "203.0.113.2";
const CUSTOMER = { email: "customer@example.com" };
const INSTANCE_SECRET = "rate-limit-instance-test-secret";

type Consumed = { key: string; maxRequests: number; windowSeconds: number };

const installCountingRedis = () => {
	const consumed: Consumed[] = [];
	const counts = new Map<string, number>();
	const client = partialFake<RedisClient>({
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
	});
	initializeRedis(client);
	return consumed;
};

const baseOptions = (extra: Partial<SenlyOptions>): SenlyOptions => ({
	version: DEFAULT_VERSION,
	database: partialFake<SenlyOptions["database"]>({}),
	redis: partialFake<RedisClient>({}),
	...extra,
});

let warnings: string[] = [];
let warningDetails: string[] = [];

type TestPluginEndpoint = { path: string; options: EndpointOptions };
type TestPluginNamespaces = Record<
	string,
	Record<string, TestPluginEndpoint> | SenlyPluginEndpointTree
>;

const fakeContext = (
	options: SenlyOptions,
	pluginNamespaces: TestPluginNamespaces = {},
): PaymentContext => {
	// SAFETY: test endpoints in pluginNamespaces are real PaymentEndpoint or StrictEndpoint instances.
	const namespaces = pluginNamespaces as PaymentContext["pluginNamespaces"];
	return partialFake<PaymentContext>({
		appName: "Senly",
		options: {
			...options,
			baseURL: "http://localhost",
		},
		baseURL: "http://localhost/api/billing",
		secret: INSTANCE_SECRET,
		pluginNamespaces: namespaces,
		paymentRegistry: createTestPaymentRegistry(),
		adapter: {},
		logger: {
			logWarning(message, fields) {
				warningDetails.push(JSON.stringify({ message, fields }));
				warnings.push(
					fields?.action === undefined ? "" : String(fields.action),
				);
			},
			error() {},
		},
		runtimeEvents: createRuntimeEvents(),
	});
};

const startSenly = (
	options: SenlyOptions,
	pluginNamespaces: TestPluginNamespaces = {},
) => initSenly(options, async () => fakeContext(options, pluginNamespaces));

const post = (
	senly: ReturnType<typeof startSenly>,
	path: string,
	clientIp?: string,
	authorization?: string,
) => {
	const headers = new Headers({ "content-type": "application/json" });
	if (clientIp) headers.set("x-real-ip", clientIp);
	if (authorization) headers.set("authorization", authorization);
	return senly.handler(
		new Request(`http://localhost/api/billing${path}`, {
			method: "POST",
			headers,
			body: JSON.stringify(CUSTOMER),
		}),
	);
};

const probeRoutes = (options: SenlyOptions) => ({
	probe: {
		probe: createPaymentEndpoint(
			"/probe",
			{
				method: "POST",
				use: [createRateLimiters(options).create],
				metadata: { public: true },
			},
			async () => ({ ok: true }),
		),
		privateProbe: createPaymentEndpoint(
			"/private-probe",
			{
				method: "POST",
				use: [createRateLimiters(options).create],
			},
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
		process.env.SENLY_STUDIO = "1";
		vi.stubEnv(
			"SENLY_SECRET",
			"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
		);
		consumed = installCountingRedis();
		warnings = [];
		warningDetails = [];
	});

	afterEach(() => {
		vi.unstubAllEnvs();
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

	it("does not warn in development when trusted headers yield no client IP", async () => {
		vi.stubEnv("NODE_ENV", "development");
		try {
			const options = baseOptions({ trustedIpHeaders: ["cf-connecting-ip"] });
			const senly = startSenly(options, probeRoutes(options));

			expect((await post(senly, "/probe")).status).toBe(200);
			expect((await post(senly, "/probe")).status).toBe(200);
			expect(consumed.map((entry) => entry.key)).toEqual([
				"rl:create",
				"rl:create",
			]);
			expect(warnings).toEqual([]);
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("warns once per process when trusted headers yield no usable client IP", async () => {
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
		expect(warnings).toEqual(["rate_limit.client_ip_missing"]);
	});

	describe("while Redis does not answer", () => {
		interface UnreliableRedisState {
			mode: "hang" | "refuse" | "answer";
			calls: number;
			count: number;
		}

		const installUnreliableRedis = () => {
			const redis: UnreliableRedisState = {
				mode: "hang",
				calls: 0,
				count: 0,
			};
			resetRedis();
			initializeRedis(
				partialFake<RedisClient>({
					async consume(
						_key: string,
						maxRequests: number,
						windowSeconds: number,
					) {
						redis.calls += 1;
						if (redis.mode === "hang") return new Promise<never>(() => {});
						if (redis.mode === "refuse") {
							throw new Error("Connection is closed. private-redis-detail");
						}
						redis.count += 1;
						return {
							admitted: redis.count <= maxRequests,
							count: Math.min(redis.count, maxRequests),
							remaining: Math.max(0, maxRequests - redis.count),
							reset: Date.now() + windowSeconds * 1000,
						};
					},
				}),
			);
			return redis;
		};

		const startLimited = () => {
			const options = baseOptions({
				trustedIpHeaders: ["x-real-ip"],
				rateLimit: ONE_CREATE_PER_MINUTE,
			});
			return startSenly(options, probeRoutes(options));
		};

		const timed = async (senly: ReturnType<typeof startSenly>) => {
			const started = performance.now();
			const response = await post(senly, "/probe", CLIENT_A);
			return { response, elapsedMs: performance.now() - started };
		};

		const pastRetryPause = () => delay(RATE_LIMIT_REDIS_RETRY_MS + 50);

		it("returns 503 on timeout and during the retry pause, then enforces the limit after recovery", async () => {
			const redis = installUnreliableRedis();
			const senly = startLimited();

			const first = await timed(senly);
			expect(first.response.status).toBe(503);
			expect(first.response.headers.get("Retry-After")).toBe("30");
			expect(await first.response.json()).toMatchObject({
				error: { code: "SERVICE_UNAVAILABLE", status: 503 },
			});
			expect(first.response.headers.get("x-ratelimit-limit")).toBeNull();
			expect(first.elapsedMs).toBeGreaterThanOrEqual(
				RATE_LIMIT_REDIS_TIMEOUT_MS - 50,
			);
			expect(first.elapsedMs).toBeLessThan(2_000);

			const paused = await timed(senly);
			expect(paused.response.status).toBe(503);
			expect(paused.elapsedMs).toBeLessThan(RATE_LIMIT_REDIS_TIMEOUT_MS / 2);
			expect(redis.calls).toBe(1);

			redis.mode = "answer";
			await pastRetryPause();
			const limited = await post(senly, "/probe", CLIENT_A);
			expect(limited.status).toBe(200);
			expect(limited.headers.get("x-ratelimit-limit")).toBe("1");
			expect((await post(senly, "/probe", CLIENT_A)).status).toBe(429);
			expect(redis.calls).toBe(3);
			expect(warnings).toEqual(["rate_limit.redis_unavailable"]);
		});

		it("refuses concurrent requests while one probe checks for recovery", async () => {
			const redis = installUnreliableRedis();
			const senly = startLimited();

			await post(senly, "/probe", CLIENT_A);
			await pastRetryPause();
			const statuses = await Promise.all(
				[1, 2, 3].map(
					async () => (await post(senly, "/probe", CLIENT_A)).status,
				),
			);
			expect(statuses).toEqual([503, 503, 503]);
			expect(redis.calls).toBe(2);

			redis.mode = "answer";
			await pastRetryPause();
			const limited = await post(senly, "/probe", CLIENT_A);
			expect(limited.headers.get("x-ratelimit-limit")).toBe("1");
			expect(warnings).toEqual(["rate_limit.redis_unavailable"]);
		});

		it("returns 503 when Redis refuses a command and warns once per outage without disclosing the error", async () => {
			const redis = installUnreliableRedis();
			redis.mode = "refuse";
			const senly = startLimited();

			const response = await post(senly, "/probe", CLIENT_A);
			expect(response.status).toBe(503);
			expect(await response.text()).not.toContain("private-redis-detail");
			expect(warningDetails.join()).not.toContain("private-redis-detail");
			await pastRetryPause();
			expect((await post(senly, "/probe", CLIENT_A)).status).toBe(503);
			expect(redis.calls).toBe(2);
			expect(warnings).toEqual(["rate_limit.redis_unavailable"]);

			redis.mode = "answer";
			await pastRetryPause();
			expect((await post(senly, "/probe", CLIENT_A)).status).toBe(200);
			redis.mode = "refuse";
			expect((await post(senly, "/probe", CLIENT_A)).status).toBe(503);
			expect(warnings).toEqual([
				"rate_limit.redis_unavailable",
				"rate_limit.redis_unavailable",
			]);

			redis.mode = "answer";
			await pastRetryPause();
			expect((await post(senly, "/probe", CLIENT_A)).status).toBe(429);
		});
	});

	describe("socket address fallback", () => {
		type TestConnection =
			| undefined
			| string
			| { remoteAddress: string }
			| { requestIP: (request: Request) => { address: string } | null }
			| { incoming: { socket: { remoteAddress: string } } };

		const postFrom = (
			senly: ReturnType<typeof startSenly>,
			connection: TestConnection,
			headers: Record<string, string> = {},
		) =>
			senly.handler(
				new Request("http://localhost/api/billing/probe", {
					method: "POST",
					headers: { "content-type": "application/json", ...headers },
					body: JSON.stringify(CUSTOMER),
				}),
				connection,
			);

		const socketOptions = () =>
			baseOptions({
				trustSocketAddress: true,
				rateLimit: ONE_CREATE_PER_MINUTE,
			});

		it("gives each socket address its own bucket when no trusted header names a client", async () => {
			const options = socketOptions();
			const senly = startSenly(options, probeRoutes(options));

			expect((await postFrom(senly, { remoteAddress: CLIENT_A })).status).toBe(
				200,
			);
			expect((await postFrom(senly, { remoteAddress: CLIENT_B })).status).toBe(
				200,
			);
			expect((await postFrom(senly, { remoteAddress: CLIENT_A })).status).toBe(
				429,
			);
			expect(consumed.map((entry) => entry.key)).toEqual([
				`rl:create:${CLIENT_A}`,
				`rl:create:${CLIENT_B}`,
				`rl:create:${CLIENT_A}`,
			]);
		});

		it("reads the address from a Bun server and from a Node server connection", async () => {
			const options = socketOptions();
			const senly = startSenly(options, probeRoutes(options));
			const bunServer = {
				requestIP: (request: Request) =>
					request instanceof Request ? { address: CLIENT_A } : null,
			};
			const nodeServer = {
				incoming: { socket: { remoteAddress: `::ffff:${CLIENT_B}` } },
			};

			await postFrom(senly, bunServer);
			await postFrom(senly, nodeServer);
			expect(consumed.map((entry) => entry.key)).toEqual([
				`rl:create:${CLIENT_A}`,
				`rl:create:${CLIENT_B}`,
			]);
		});

		it("prefers a usable trusted header over the socket address", async () => {
			const options = baseOptions({
				trustedIpHeaders: ["x-real-ip"],
				trustSocketAddress: true,
				rateLimit: ONE_CREATE_PER_MINUTE,
			});
			const senly = startSenly(options, probeRoutes(options));

			await postFrom(
				senly,
				{ remoteAddress: CLIENT_A },
				{
					"x-real-ip": CLIENT_B,
				},
			);
			await postFrom(
				senly,
				{ remoteAddress: CLIENT_A },
				{
					"x-real-ip": "not-an-ip",
				},
			);
			expect(consumed.map((entry) => entry.key)).toEqual([
				`rl:create:${CLIENT_B}`,
				`rl:create:${CLIENT_A}`,
			]);
		});

		it("ignores the socket address unless trustSocketAddress is set", async () => {
			const options = baseOptions({ rateLimit: ONE_CREATE_PER_MINUTE });
			const senly = startSenly(options, probeRoutes(options));

			await postFrom(senly, { remoteAddress: CLIENT_A });
			expect(consumed.map((entry) => entry.key)).toEqual(["rl:create"]);
		});

		it("ignores a connection object a caller could build from request headers", async () => {
			const options = socketOptions();
			const senly = startSenly(options, probeRoutes(options));

			await postFrom(senly, undefined, { "x-real-ip": CLIENT_A });
			await postFrom(senly, "203.0.113.9");
			expect(consumed.map((entry) => entry.key)).toEqual([
				"rl:create",
				"rl:create",
			]);
		});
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
		expect(retryAfter).toBeLessThanOrEqual(60);
		const body = await rejected.json();
		expect(body).toMatchObject({
			error: {
				code: "RATE_LIMIT_EXCEEDED",
				status: 429,
				context: {
					limit: 1,
					remaining: 0,
					reset,
					retry_after: retryAfter,
					category: "create",
				},
			},
		});
		expect(body.error).not.toHaveProperty("action");
		expect(body.error).not.toHaveProperty("agent");
	});

	it("tells a rejected server caller of a non-public route how to retry", async () => {
		vi.stubEnv("NODE_ENV", "development");
		const options = baseOptions({
			trustedIpHeaders: ["x-real-ip"],
			rateLimit: ONE_CREATE_PER_MINUTE,
		});
		const senly = startSenly(options, probeRoutes(options));
		const authorization = `Bearer ${tunnelEventsToken(INSTANCE_SECRET)}`;

		expect(
			(await post(senly, "/private-probe", CLIENT_A, authorization)).status,
		).toBe(200);
		const rejected = await post(
			senly,
			"/private-probe",
			CLIENT_A,
			authorization,
		);

		expect(rejected.status).toBe(429);
		const retryAfter = Number(rejected.headers.get("Retry-After"));
		expect(retryAfter).toBeGreaterThanOrEqual(1);
		expect(retryAfter).toBeLessThanOrEqual(60);
		expect(await rejected.json()).toMatchObject({
			error: {
				code: "RATE_LIMIT_EXCEEDED",
				status: 429,
				action: rateLimitGuidance(retryAfter).action,
				agent: {
					retry: "after_wait",
					wait_seconds: retryAfter,
					needs_customer: false,
					instruction: expect.stringMatching(/^Wait \d+ seconds?/),
				},
			},
		});
	});

	it("never limits or labels in-process calls", async () => {
		const options = baseOptions({ rateLimit: ONE_CREATE_PER_MINUTE });
		const api = toPaymentEndpoints(
			probeRoutes(options).probe,
			fakeContext(options),
		);

		for (let call = 0; call < 3; call += 1) {
			// SAFETY: toPaymentEndpoints accepts returnHeaders at runtime and resolves to { headers, response }.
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

		await post(senly, "/pay/pay_rate_limit_probe");
		const rejected = await post(senly, "/pay/pay_rate_limit_probe");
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
					{ method: "POST", use: [probe.read], metadata: { public: true } },
					async () => ({ ok: true }),
				),
			},
		});
		const read = await post(readSenly, "/probe-read");
		expect(read.headers.get("X-RateLimit-Limit")).toBe("500");
	});

	it("gives validation its own bucket of 1000 a minute that rateLimit.limits.validate can change", async () => {
		const routesFor = (options: SenlyOptions) => {
			const limiters = createRateLimiters(options);
			return {
				probe: {
					validate: createPaymentEndpoint(
						"/probe-validate",
						{
							method: "POST",
							use: [limiters.validate],
							metadata: { public: true },
						},
						async () => ({ ok: true }),
					),
				},
			};
		};
		const defaults = baseOptions({ trustedIpHeaders: [] });
		const standard = await post(
			startSenly(defaults, routesFor(defaults)),
			"/probe-validate",
		);
		expect(standard.headers.get("X-RateLimit-Limit")).toBe("1000");
		expect(consumed[0]).toEqual({
			key: "rl:validate",
			maxRequests: 1000,
			windowSeconds: 60,
		});

		const tightened = baseOptions({
			trustedIpHeaders: [],
			rateLimit: {
				limits: { validate: { maxRequests: 7, windowSeconds: 10 } },
			},
		});
		const custom = await post(
			startSenly(tightened, routesFor(tightened)),
			"/probe-validate",
		);
		expect(custom.headers.get("X-RateLimit-Limit")).toBe("7");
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
		const options = baseOptions({
			trustedIpHeaders: ["x-real-ip"],
			rateLimit: ONE_CREATE_PER_MINUTE,
		});
		const paymentRegistry = await createPaybillRegistry("600000");
		const senly = initSenly(options, async () => ({
			...fakeContext(options),
			paymentRegistry,
		}));

		for (const name of ["stk", "c2bValidation", "c2bConfirmation"]) {
			const callback = paymentRegistry.configured?.callbacks.find(
				(route) => route.name === name,
			);
			if (!callback) throw new Error("Missing callback " + name);
			const path = new URL(callback.url).pathname.replace(
				/^\/api\/billing\//,
				"/",
			);
			await post(senly, path, SAFARICOM_IP);
			const repeat = await post(senly, path, SAFARICOM_IP);
			expect(repeat.status).not.toBe(404);
			expect(repeat.status).not.toBe(429);
		}
		expect(consumed).toEqual([]);

		await post(senly, "/pay/pay_rate_limit_probe", SAFARICOM_IP);
		expect(
			(await post(senly, "/pay/pay_rate_limit_probe", SAFARICOM_IP)).status,
		).toBe(429);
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
						metadata: { scope: "http", public: true },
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
			[resolved!.namespace]: resolved!.endpoints ?? {},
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
	const startupWarnings = async (options: SenlyOptions, action: string) => {
		await initRuntimeLogger("rate-limit-test", { silent: true });
		const actions: string[] = [];
		const unsubscribe = subscribeToLogs((event) => {
			actions.push(
				Object.prototype.toString.call(event.action) === "[object String]"
					? String(event.action)
					: "",
			);
		});
		try {
			await createPaymentContext(partialFake<DBAdapter>({}), options);
			await flushRuntimeLogs();
		} finally {
			unsubscribe();
		}
		return actions.filter((entry) => entry === action);
	};

	it("warns once when the Redis client has no release and stays quiet when it has one", async () => {
		Reflect.deleteProperty(globalThis, Symbol.for("senly.runtime"));
		const trusted = { trustedIpHeaders: ["x-real-ip"] };
		const withRelease = baseOptions({
			...trusted,
			redis: partialFake<RedisClient>({ release: async () => {} }),
		});

		expect(
			await startupWarnings(withRelease, "rate_limit.release_missing"),
		).toHaveLength(0);
		expect(
			await startupWarnings(baseOptions(trusted), "rate_limit.release_missing"),
		).toHaveLength(1);
	});

	it("warns once per process when no client IP header is trusted", async () => {
		expect(
			await startupWarnings(baseOptions({}), "rate_limit.shared_bucket"),
		).toHaveLength(1);
	});

	it("stays quiet when a client IP header is trusted or limiting is off", async () => {
		expect(
			await startupWarnings(
				baseOptions({ trustedIpHeaders: ["x-real-ip"] }),
				"rate_limit.shared_bucket",
			),
		).toHaveLength(0);
		expect(
			await startupWarnings(
				baseOptions({ rateLimit: { enabled: false } }),
				"rate_limit.shared_bucket",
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
				partialFake<DBAdapter>({}),
				baseOptions({ rateLimit: { limits: { read: limit } } }),
			),
		).rejects.toThrow(`rateLimit.limits.read.${field}`);
	});

	it.each(["reads", "billing"])(
		"rejects a limit for the unknown category '%s' instead of ignoring it",
		async (category) => {
			const limits = { [category]: { maxRequests: 10, windowSeconds: 60 } };
			// SAFETY: the unknown rateLimit.limits category is the invalid input under test.
			await expect(
				createPaymentContext(
					partialFake<DBAdapter>({}),
					baseOptions({ rateLimit: { limits } as never }),
				),
			).rejects.toThrow(`Unknown rateLimit.limits category '${category}'`);
		},
	);

	it.each([0, 1.5])(
		"rejects rateLimit.promotionCodeFailures.perPaymentLink %s",
		async (perPaymentLink) => {
			// SAFETY: createPaymentContext rejects the options before it reads the database.
			await expect(
				createPaymentContext(
					{} as never,
					baseOptions({
						rateLimit: { promotionCodeFailures: { perPaymentLink } },
					}),
				),
			).rejects.toThrow("rateLimit.promotionCodeFailures.perPaymentLink");
		},
	);

	it("rejects an unknown rateLimit.promotionCodeFailures field instead of ignoring it", async () => {
		// SAFETY: createPaymentContext rejects the options before it reads the database, and the
		// unknown field is the input under test.
		await expect(
			createPaymentContext(
				{} as never,
				baseOptions({
					rateLimit: { promotionCodeFailures: { perLink: 100 } } as never,
				}),
			),
		).rejects.toThrow(
			"Unknown rateLimit.promotionCodeFailures field 'perLink'",
		);
	});
});
