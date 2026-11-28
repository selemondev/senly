import { randomUUID } from "node:crypto";

import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import {
	CollectionMethod,
	InvoiceStatus,
	PaymentIntentStatus,
} from "@senly/shared";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { createSenly } from "@/core/init";
import { drainDeliveries } from "@/core/providers/daraja/simulator";
import { resetRedis } from "@/core/redis";
import { tunnelEventsToken } from "@/core/security";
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
import { answerSafaricom, callsSafaricomApi } from "@/test-support/safaricom";

const unavailable = integrationUnavailableReason() ?? redisUnavailableReason();
const BASE_URL = "http://localhost:3000";

const ENV_OVERRIDES: Record<string, string | undefined> = {
	NODE_ENV: "development",
	SENLY_STUDIO: undefined,
	SENLY_WEBHOOK_SECRET:
		"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
	DARAJA_CONSUMER_KEY: "test-consumer-key",
	DARAJA_CONSUMER_SECRET: "test-consumer-secret",
	DARAJA_BUSINESS_SHORT_CODE: "174379",
	DARAJA_PASS_KEY: "test-pass-key",
};

const waitFor = <T>(read: () => Promise<T>, done: (value: T) => boolean) =>
	vi.waitFor(
		async () => {
			await drainDeliveries();
			const value = await read();
			if (!done(value)) {
				throw new Error(`Still waiting; last value: ${JSON.stringify(value)}`);
			}
			return value;
		},
		{ timeout: 30_000, interval: 100 },
	);

describe.skipIf(unavailable !== null)(
	"Daraja simulator on a test clock (real PostgreSQL + Redis + worker)",
	() => {
		const savedEnv: Record<string, string | undefined> = {};
		let database: TestDatabase;
		let redis: TestRedis;
		let client: Redis;
		let senly: Payment<SenlyOptions>;
		const realFetch = globalThis.fetch;
		const fetchSpy = vi
			.spyOn(globalThis, "fetch")
			.mockImplementation(answerSafaricom(realFetch));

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
				appName: "simulator-test",
				baseURL: BASE_URL,
				version: DEFAULT_VERSION,
				database: () => database.adapter,
				redis: ioRedisAdapter({ client }),
				testClocks: true,
			});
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

		const payInvoice = (invoiceId: string, paymentMethodId: string) =>
			senly.handler(
				new Request(`${BASE_URL}/api/billing/invoices/${invoiceId}/pay`, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						authorization: `Bearer ${tunnelEventsToken("5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a")}`,
						"idempotency-key": randomUUID(),
					},
					body: JSON.stringify({ payment_method_id: paymentMethodId }),
				}),
			);

		const intentFor = async (invoiceId: string) => {
			const invoice = await database.internalAdapter.findInvoiceById(invoiceId);
			return invoice?.payment_intent_id
				? database.internalAdapter.findPaymentIntentById(
						invoice.payment_intent_id,
					)
				: null;
		};

		it("fails on insufficient funds, then succeeds with a queued success, all without Safaricom", async () => {
			const internalAdapter = database.internalAdapter;
			const clock = await internalAdapter.createTestClock({
				name: "simulator",
				frozen_time: new Date("2030-01-01T00:00:00Z"),
			});
			const customer = await internalAdapter.createCustomer({
				email: "insufficient@example.com",
				first_name: "Akinyi",
				phone_number: "+254708000002",
				test_clock_id: clock.id,
			});
			const paymentMethod = await internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: "+254708000002" },
				provider: "DARAJA",
			});
			const invoice = await internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
			});
			await database.pool.query(
				`update invoices
				   set status = 'OPEN', number = 'INV-' || substr(md5(id::text), 1, 8), subtotal = 10000, total = 10000, amount_due = 10000,
				       finalized_at = now(), updated_at = now()
				 where id = $1`,
				[stripPrefix(invoice.id)],
			);

			const first = await payInvoice(invoice.id, paymentMethod.id);
			expect(first.status).toBe(200);

			const failed = await waitFor(
				() => intentFor(invoice.id),
				(intent) => intent?.latest_attempt?.status === "FAILED",
			);
			expect(failed?.status).toBe(PaymentIntentStatus.REQUIRES_CONFIRMATION);
			expect(failed?.test_clock_id).toBe(clock.id);
			expect(failed?.latest_attempt?.last_error).toMatchObject({
				type: "payment_error",
				code: "insufficient_funds",
				provider_code: "1",
			});

			const { rows: events } = await database.pool.query<{
				event_type: string;
			}>(
				"select event_type from provider_event_records where payment_intent_id = $1",
				[stripPrefix(failed?.id ?? "")],
			);
			expect(events.map((event) => event.event_type)).toEqual(["stk.callback"]);

			await internalAdapter.pushTestClockOutcomes(clock.id, [
				{ kind: "payment", network: "mpesa", outcome: "success" },
			]);
			const second = await payInvoice(invoice.id, paymentMethod.id);
			expect(second.status).toBe(200);

			const paid = await waitFor(
				() => internalAdapter.findInvoiceById(invoice.id),
				(row) => row?.status === InvoiceStatus.PAID,
			);
			expect(paid?.amount_paid).toBe(10000);
			expect(await intentFor(invoice.id)).toMatchObject({
				status: PaymentIntentStatus.SUCCEEDED,
			});

			const safaricomCalls = fetchSpy.mock.calls.filter(([input]) =>
				callsSafaricomApi(input),
			);
			expect(safaricomCalls).toHaveLength(0);
		}, 90_000);
	},
);
