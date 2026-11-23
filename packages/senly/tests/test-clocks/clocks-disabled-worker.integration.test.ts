import { randomUUID } from "node:crypto";

import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import {
	CollectionMethod,
	Currency,
	EventsEnum,
	PaymentIntentStatus,
	PaymentProviders,
	RefundStatus,
} from "@senly/shared";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { createSenly } from "@/core/init";
import {
	currentPromptRound,
	readAttemptRound,
} from "@/core/payments/attempts/attempt-rounds";
import { DARAJA_PROVIDER_ACCOUNT_ID } from "@/core/providers/daraja/idempotency";
import { enqueueRefundInitiation } from "@/core/queue/queues/jobs";
import { resetRedis } from "@/core/redis";
import { paymentMethodCreateRequestSchema } from "@/core/schemas";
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
				secret:
					"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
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

		const safaricomCalls = () =>
			fetchSpy.mock.calls.filter(([input]) =>
				urlOf(input).includes("safaricom.co.ke"),
			);

		const eventsFor = async (type: string, objectId: string) => {
			const { rows } = await database.pool.query<{ id: string }>(
				"select id from events where type = $1 and object_id = $2",
				[type, stripPrefix(objectId)],
			);
			return rows;
		};

		const requireQueues = async () => {
			const queues = await senly.$queues;
			if (!queues) throw new Error("the app exposes no queues");
			return queues;
		};

		const expectFailedOnce = async (jobId: string) => {
			const queues = await requireQueues();
			await vi.waitFor(
				async () => {
					expect(await (await queues.payment.getJob(jobId))?.getState()).toBe(
						"failed",
					);
				},
				{ timeout: 10_000, interval: 100 },
			);
			expect((await queues.payment.getJob(jobId))?.attemptsMade).toBe(1);
		};

		it("fails the STK job without retries, fails the intent once, and never calls Safaricom", async () => {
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
				   set status = 'OPEN', number = 'INV-' || substr(md5(id::text), 1, 8), subtotal = 10000, total = 10000, amount_due = 10000,
				       finalized_at = now(), updated_at = now()
				 where id = $1`,
				[stripPrefix(invoice.id)],
			);

			const paid = await senly.handler(
				new Request(`${BASE_URL}/api/billing/invoices/${invoice.id}/pay`, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						"idempotency-key": crypto.randomUUID(),
						authorization: `Bearer ${tunnelEventsToken("5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a")}`,
					},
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
					if (found?.status !== PaymentIntentStatus.FAILED) {
						throw new Error(`Intent not failed yet: ${found?.status}`);
					}
					return found;
				},
				{ timeout: 30_000, interval: 100 },
			);
			expect(intent.test_clock_id).toBe(clock.id);
			expect(intent.last_error).toMatchObject({
				type: "invalid_request_error",
				code: "test_clocks_disabled",
				message:
					"Test clocks are turned off, and this payment belongs to a test clock customer.",
				provider_code: null,
			});
			expect(
				await eventsFor(EventsEnum.PAYMENT_INTENT_FAILED, intent.id),
			).toHaveLength(1);

			await expectFailedOnce(
				`pay-init-${intent.id}-${currentPromptRound(await readAttemptRound(internalAdapter, intent.id))}`,
			);
			expect(safaricomCalls()).toHaveLength(0);
		}, 90_000);

		it("fails the reversal job without retries, fails the refund, and never calls Safaricom", async () => {
			const internalAdapter = database.internalAdapter;
			const clock = await internalAdapter.createTestClock({
				name: "left on for a refund",
				frozen_time: new Date("2030-01-01T00:00:00Z"),
			});
			const customer = await internalAdapter.createCustomer({
				email: "clocked-refund@example.com",
				first_name: "Otieno",
				phone_number: "+254708000004",
				test_clock_id: clock.id,
			});
			const intent = await internalAdapter.createPaymentIntent({
				amount: 10_000,
				currency: Currency.KES,
				phone_number: "+254708000004",
				customer_id: customer.id,
				provider: PaymentProviders.DARAJA,
			});
			await database.pool.query(
				`update payment_intents
				   set status = 'SUCCEEDED', provider_transaction_id = 'SIMRCPT001',
				       completed_at = now(), test_clock_id = $2
				 where id = $1`,
				[stripPrefix(intent.id), stripPrefix(clock.id)],
			);
			const refundId = randomUUID();
			await database.pool.query(
				`insert into refunds
				   (id, payment_intent_id, customer_id, amount, payment_provider, status, test_clock_id, updated_at)
				 values ($1, $2, $3, 10000, 'DARAJA', 'PROCESSING', $4, now())`,
				[
					refundId,
					stripPrefix(intent.id),
					stripPrefix(customer.id),
					stripPrefix(clock.id),
				],
			);

			const queues = await requireQueues();
			await enqueueRefundInitiation(queues, {
				refund_id: refundId,
				provider: PaymentProviders.DARAJA,
				provider_account_id: DARAJA_PROVIDER_ACCOUNT_ID,
			});

			const refund = await vi.waitFor(
				async () => {
					const found = await internalAdapter.findRefundById(refundId);
					if (found?.status !== RefundStatus.FAILED) {
						throw new Error(`Refund not failed yet: ${found?.status}`);
					}
					return found;
				},
				{ timeout: 30_000, interval: 100 },
			);
			expect(refund.last_error).toMatchObject({
				type: "invalid_request_error",
				code: "test_clocks_disabled",
				provider_code: null,
			});

			await expectFailedOnce(`refund-init-${refundId}`);
			expect(safaricomCalls()).toHaveLength(0);
		}, 90_000);
	},
);
