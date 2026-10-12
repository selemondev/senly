// A clocked row reaching a worker started without test clocks must fail without touching Safaricom.
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { CollectionMethod, PaymentProviders } from "@senly/shared";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { createSenly } from "@/core/init";
import { resetRedis } from "@/core/redis";
import { paymentMethodCreateRequestSchema } from "@/core/schemas";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import { DEFAULT_VERSION } from "@/core/utils/version";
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

const unavailable = integrationUnavailableReason() ?? redisUnavailableReason();
const BASE_URL = "http://localhost:3000";

const ENV_OVERRIDES: Record<string, string | undefined> = {
	NODE_ENV: "development",
	SENLY_STUDIO: undefined,
	DARAJA_CONSUMER_KEY: "test-consumer-key",
	DARAJA_CONSUMER_SECRET: "test-consumer-secret",
	DARAJA_BUSINESS_SHORT_CODE: "174379",
	DARAJA_PASS_KEY: "test-pass-key",
};

const urlOf = (input: Parameters<typeof fetch>[0]) =>
	String(input instanceof Request ? input.url : input);

describe.skipIf(unavailable !== null)(
	"clocked payment in a process without test clocks (real PostgreSQL + Redis + worker)",
	() => {
		const savedEnv: Record<string, string | undefined> = {};
		let database: TestDatabase;
		let redis: TestRedis;
		let client: Redis;
		let senly: Payment<SenlyOptions>;
		const realFetch = globalThis.fetch;
		// Answers Safaricom so a regression shows up as a recorded call instead of a network request.
		const fetchSpy = vi
			.spyOn(globalThis, "fetch")
			.mockImplementation(async (input, init) =>
				urlOf(input).includes("safaricom.co.ke")
					? new Response("{}", { status: 500 })
					: realFetch(input, init),
			);

		beforeAll(async () => {
			for (const [key, value] of Object.entries(ENV_OVERRIDES)) {
				savedEnv[key] = process.env[key];
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}

			database = await createTestDatabase();
			redis = await createTestRedis();
			client = new Redis({
				host: redis.host,
				port: redis.port,
				lazyConnect: true,
				maxRetriesPerRequest: null,
			});
			await client.connect();
			resetRedis();

			senly = createSenly<SenlyOptions>({
				appName: "clocks-disabled-test",
				baseURL: BASE_URL,
				secret: "clocks-disabled-test-secret",
				version: DEFAULT_VERSION,
				database: () => database.adapter,
				redis: ioRedisAdapter({ client }),
			} as SenlyOptions);
			await senly.$context;
		}, 120_000);

		afterAll(async () => {
			fetchSpy.mockRestore();
			const queues = await senly?.$queues;
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			resetRedis();
			client?.disconnect();
			await redis?.teardown();
			await database?.teardown();
			for (const [key, value] of Object.entries(savedEnv)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}, 120_000);

		it("fails the STK job without retries, records why, and never calls Safaricom", async () => {
			const internalAdapter = database.internalAdapter;
			const clock = await internalAdapter.createTestClock({
				name: "left on",
				frozen_time: new Date("2030-01-01T00:00:00Z"),
			});
			const customer = await internalAdapter.createCustomer({
				email: "clocked@example.com",
				first_name: "Wanjiku",
				phone_number: "+254708000003",
				test_clock_id: clock.id,
			});
			const paymentMethod = await internalAdapter.createPaymentMethod(
				paymentMethodCreateRequestSchema.parse({
					customer_id: customer.id,
					phone_number: "+254708000003",
					provider: PaymentProviders.DARAJA,
				}),
			);
			const invoice = await internalAdapter.createInvoice({
				customer_id: customer.id,
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
			});
			await database.pool.query(
				`update invoices
				   set status = 'OPEN', subtotal = 10000, total = 10000, amount_due = 10000,
				       finalized_at = now(), updated_at = now()
				 where id = $1`,
				[stripPrefix(invoice.id)],
			);

			const paid = await senly.handler(
				new Request(`${BASE_URL}/api/billing/invoices/${invoice.id}/pay`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ payment_method_id: paymentMethod.id }),
				}),
			);
			expect(paid.status).toBe(200);

			const intent = await vi.waitFor(
				async () => {
					const row = await internalAdapter.findInvoiceById(invoice.id);
					const found = row?.payment_intent_id
						? await internalAdapter.findPaymentIntentById(row.payment_intent_id)
						: null;
					if (!found?.last_error) throw new Error("No error recorded yet");
					return found;
				},
				{ timeout: 30_000, interval: 100 },
			);
			expect(intent.test_clock_id).toBe(clock.id);
			expect(intent.last_error).toMatchObject({ code: "TEST_CLOCKS_DISABLED" });

			const queues = await senly.$queues;
			const job = await queues.payment.getJob(`pay-init-${intent.id}`);
			await vi.waitFor(
				async () => {
					expect(await job?.getState()).toBe("failed");
				},
				{ timeout: 10_000, interval: 100 },
			);
			const failed = await queues.payment.getJob(`pay-init-${intent.id}`);
			expect(failed?.attemptsMade).toBe(1);

			const safaricomCalls = fetchSpy.mock.calls.filter(([input]) =>
				urlOf(input).includes("safaricom.co.ke"),
			);
			expect(safaricomCalls).toHaveLength(0);
		}, 90_000);
	},
);
