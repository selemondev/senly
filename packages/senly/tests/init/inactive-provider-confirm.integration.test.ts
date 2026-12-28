import { setDefaultTimeout } from "bun:test";

import { ApiError, EndpointError } from "@senly/errors";
import { daraja } from "@senly/provider/daraja";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Currency, PaymentIntentStatus } from "@senly/shared";
import { Redis } from "ioredis";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { confirmPaymentIntent } from "@/core/api/routes/payment-intents/index";
import { createSenly } from "@/core/init";
import { captureProviders } from "@/core/providers/configured";
import { enqueueAttemptSendJob } from "@/core/queue/queues/jobs";
import { closeRunningSenly } from "@/core/runtime/instance";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import type { RateLimiters } from "@/core/types/redis";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { createInactivePaymentRegistry } from "@/test-support/inactive-payment-registry";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import { installCatalog } from "@/test-support/provider-scope";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const skip = integrationUnavailableReason() ?? redisUnavailableReason();

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

describe.skipIf(skip !== null)(
	"confirm with M-PESA inactive (real PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let client: Redis;
		const active = createTestPaymentRegistry();
		let restoreCatalog: (() => void) | undefined;
		const fetchCalls: string[] = [];

		beforeAll(async () => {
			[kit, redis] = await Promise.all([
				createTestDatabase("2026-11-26", () => active),
				createTestRedis(),
			]);
			client = new Redis({
				host: redis.host,
				port: redis.port,
				lazyConnect: true,
			});
			await client.connect();
		}, 180_000);

		afterAll(async () => {
			active.shutdown();
			client?.disconnect();
			await Promise.allSettled([kit?.teardown(), redis?.teardown()]);
		}, 60_000);

		beforeEach(() => {
			vi.stubEnv(
				"SENLY_SECRET",
				"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
			);
			vi.stubEnv("NODE_ENV", "test");
			vi.stubEnv("SENLY_STUDIO", undefined);
			for (const { name } of Object.values(daraja().config))
				vi.stubEnv(name, undefined);
			vi.stubGlobal(
				"fetch",
				vi.fn((input: string | URL | Request, init?: RequestInit) => {
					fetchCalls.push(input instanceof Request ? input.url : String(input));
					throw new Error(
						"Unexpected network call during inactive-provider confirmation",
					);
				}),
			);
		});

		afterEach(async () => {
			restoreCatalog?.();
			await closeRunningSenly();
			vi.unstubAllEnvs();
			vi.unstubAllGlobals();
			fetchCalls.length = 0;
		});

		const rowCount = async (
			table: "events" | "idempotency_records" | "payment_attempts",
		) =>
			(
				await kit.pool.query<{ n: number }>(
					`select count(*)::int as n from ${table}`,
				)
			).rows[0]?.n ?? 0;

		const start = async () => {
			// SAFETY: ioredis' overloads don't fit the adapter's structural client type.
			const senly = createSenly({
				version: "2026-11-26",
				appName: "inactive-provider-confirm",
				baseURL: "http://127.0.0.1:0",
				database: kit.stockPool(),
				redis: ioRedisAdapter({ client: client as never }),
				telemetry: { enabled: false },
			} as never) as Payment<SenlyOptions>;
			const runtime = await senly.$context;
			restoreCatalog = installCatalog(
				captureProviders({ providers: { daraja: daraja() } }),
			);
			return {
				context: {
					...runtime,
					paymentRegistry: createInactivePaymentRegistry(),
				},
				queues: await senly.$queues,
			};
		};

		it("starts with only SENLY_SECRET and refuses a confirm with PAYMENT_METHOD_INACTIVE, saving and queueing nothing", async () => {
			const { context, queues } = await start();

			expect(context.paymentRegistry.has("daraja")).toBe(false);

			const customer = await kit.internalAdapter.createCustomer({
				email: "wanjiku@example.com",
				first_name: "Wanjiku",
				phone_number: "+254712345678",
			});
			const created = await kit.internalAdapter.createPaymentIntent({
				amount: 100_000,
				currency: Currency.KES,
				phone_number: "+254712345678",
				customer_id: customer.id,
				provider: "daraja",
			});
			const waitingBefore = await queues?.payment.count();
			const idempotencyBefore = await rowCount("idempotency_records");
			const eventsBefore = await rowCount("events");
			const attemptsBefore = await rowCount("payment_attempts");

			const confirm = async (
				body: {
					network?: string;
					provider?: string;
					payment_method?: { type: string; network: string; asset: string };
				},
				headers: Record<string, string>,
			) => {
				try {
					// SAFETY: better-call endpoints are callable with their input object.
					await (confirmPaymentIntent(rateLimiters) as DirectEndpoint)({
						context,
						params: { id: created.id },
						query: {},
						body,
						request: new Request("https://merchant.example.com", {
							method: "POST",
							headers: {
								"idempotency-key": `key-${crypto.randomUUID()}`,
								...headers,
							},
						}),
						asResponse: true,
					});
					return null;
				} catch (error) {
					return error instanceof EndpointError ? error.cause : error;
				}
			};

			const mpesaRefusal = await confirm({}, {});
			if (!(mpesaRefusal instanceof ApiError)) throw mpesaRefusal;
			expect(mpesaRefusal).toMatchObject({
				errorCode: "PAYMENT_METHOD_INACTIVE",
				statusCode: 400,
				context: {
					provider: "daraja",
					networks: [
						expect.objectContaining({ id: "mpesa", state: "incomplete" }),
					],
				},
			});
			expect(mpesaRefusal.guidance?.action).toContain(
				"missing_variable DARAJA_PASS_KEY",
			);

			const stablecoinRefusal = await confirm(
				{
					network: "base",
					provider: "OTHER",
					payment_method: {
						type: "stablecoin",
						network: "base",
						asset: "USDC",
					},
				},
				{ "x-payment-method": "stablecoin", "x-payment-network": "base" },
			);
			if (!(stablecoinRefusal instanceof ApiError)) throw stablecoinRefusal;
			expect(stablecoinRefusal).toMatchObject({
				errorCode: "PAYMENT_METHOD_INACTIVE",
				statusCode: 400,
				context: {
					selection: { type: "stablecoin", network: "base", asset: "USDC" },
				},
			});
			const after = await kit.internalAdapter.findPaymentIntentById(created.id);
			expect(await rowCount("idempotency_records")).toBe(idempotencyBefore);
			expect(await rowCount("events")).toBe(eventsBefore);
			expect(await rowCount("payment_attempts")).toBe(attemptsBefore);
			expect(after?.status).toBe(PaymentIntentStatus.REQUIRES_CONFIRMATION);
			expect(after?.updated_at).toEqual(created.updated_at);
			expect(await queues?.payment.count()).toBe(waitingBefore);
			expect(fetchCalls.filter((url) => url.includes("safaricom"))).toEqual([]);
		});

		it("defers a queued prompt when its provider is not configured at worker startup without sending or losing the attempt", async () => {
			const { queues } = await start();
			if (!queues) throw new Error("the instance started without queues");
			const customer = await kit.internalAdapter.createCustomer({
				email: "achieng@example.com",
				first_name: "Achieng",
				phone_number: "+254712345679",
			});
			const created = await kit.internalAdapter.createPaymentIntent({
				amount: 100_000,
				currency: Currency.KES,
				phone_number: "+254712345679",
				customer_id: customer.id,
				provider: "daraja",
			});
			const confirmed = await kit.internalAdapter.confirmPaymentIntent(
				created.id,
			);
			if (!confirmed) throw new Error("the intent could not be confirmed");

			const attempt = confirmed.latest_attempt;
			if (!attempt) throw new Error("Expected an unsent payment attempt");
			const job = await enqueueAttemptSendJob(queues, {
				attempt_id: attempt.id,
				network: attempt.network,
				explicit_confirmation: true,
			});
			await vi.waitFor(
				async () => expect(await job.getState()).toBe("delayed"),
				{ timeout: 20000 },
			);
			const after = await kit.internalAdapter.findPaymentAttempt(attempt.id);
			expect(after).toMatchObject({
				status: "STARTED",
				sent_at: null,
				provider_reference: null,
			});
			expect(fetchCalls.filter((url) => url.includes("safaricom"))).toEqual([]);
		});
	},
);
