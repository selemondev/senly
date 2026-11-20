import { ApiError, EndpointError } from "@senly/errors";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { PaymentIntentStatus, PaymentProviders } from "@senly/shared";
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
import { describeProviders } from "@/core/providers/catalog";
import { closeRunningSenly } from "@/core/runtime/instance";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import type { RateLimiters } from "@/core/types/redis";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const skip = integrationUnavailableReason() ?? redisUnavailableReason();

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

type DirectEndpoint = (input: Record<string, unknown>) => Promise<unknown>;

describe.skipIf(skip !== null)(
	"confirm with M-PESA inactive (real PostgreSQL)",
	{ timeout: 60_000 },
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let client: Redis;
		const fetchCalls: string[] = [];

		beforeAll(async () => {
			[kit, redis] = await Promise.all([
				createTestDatabase(),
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
			client?.disconnect();
			await Promise.allSettled([kit?.teardown(), redis?.teardown()]);
		}, 60_000);

		beforeEach(() => {
			vi.stubEnv(
				"SENLY_WEBHOOK_SECRET",
				"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
			);
			vi.stubEnv("NODE_ENV", "test");
			vi.stubEnv("SENLY_STUDIO", undefined);
			for (const { variables } of describeProviders()) {
				for (const { name } of variables) vi.stubEnv(name, undefined);
			}
			const realFetch = globalThis.fetch;
			vi.stubGlobal(
				"fetch",
				vi.fn((input: string | URL | Request, init?: RequestInit) => {
					fetchCalls.push(input instanceof Request ? input.url : String(input));
					return realFetch(input, init);
				}),
			);
		});

		afterEach(async () => {
			await closeRunningSenly();
			vi.unstubAllEnvs();
			vi.unstubAllGlobals();
			fetchCalls.length = 0;
		});

		it("starts with only SENLY_WEBHOOK_SECRET and refuses a confirm with PAYMENT_METHOD_INACTIVE, saving and queueing nothing", async () => {
			// SAFETY: ioredis' overloads don't fit the adapter's structural client type.
			const senly = createSenly({
				appName: "inactive-provider-confirm",
				baseURL: "http://127.0.0.1:0",
				database: kit.stockPool(),
				redis: ioRedisAdapter({ client: client as never }),
				telemetry: { enabled: false },
			} as never) as Payment<SenlyOptions>;
			const context = await senly.$context;
			const queues = await senly.$queues;

			expect(context.paymentRegistry.has(PaymentProviders.DARAJA)).toBe(false);

			const customer = await kit.internalAdapter.createCustomer({
				email: "wanjiku@example.com",
				first_name: "Wanjiku",
				phone_number: "+254712345678",
			});
			const created = await kit.internalAdapter.createPaymentIntent({
				amount: 100_000,
				currency: "KES",
				phone_number: "+254712345678",
				customer_id: customer.id,
				provider: PaymentProviders.DARAJA,
			});
			const waitingBefore = await queues?.payment.count();

			const refusal = await (
				confirmPaymentIntent(rateLimiters) as DirectEndpoint
			)({
				context,
				params: { id: created.id },
				body: {},
				request: new Request("https://merchant.example.com", {
					method: "POST",
					headers: { "idempotency-key": `key-${crypto.randomUUID()}` },
				}),
				asResponse: true,
			}).then(
				() => null,
				(error: unknown) =>
					error instanceof EndpointError ? error.cause : error,
			);

			if (!(refusal instanceof ApiError)) throw refusal;
			expect(refusal).toMatchObject({
				errorCode: "PAYMENT_METHOD_INACTIVE",
				statusCode: 400,
				context: {
					provider: "mpesa",
					networks: [expect.objectContaining({ id: "mpesa", state: "unset" })],
				},
			});
			expect(refusal.guidance?.action).toContain(
				"missing_variable DARAJA_PASS_KEY",
			);
			const after = await kit.internalAdapter.findPaymentIntentById(created.id);
			expect(after?.status).toBe(PaymentIntentStatus.REQUIRES_CONFIRMATION);
			expect(after?.updated_at).toEqual(created.updated_at);
			expect(await queues?.payment.count()).toBe(waitingBefore);
			expect(fetchCalls.filter((url) => url.includes("safaricom"))).toEqual([]);
		});
	},
);
