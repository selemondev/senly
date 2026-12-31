import { randomUUID } from "node:crypto";

import { daraja } from "@senly/provider/daraja";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import {
	CollectionMethod,
	Currency,
	EventsEnum,
	PaymentIntentStatus,
	RefundStatus,
} from "@senly/shared";
import { Redis } from "ioredis";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	vi,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { createSenly } from "@/core/init";
import {
	attemptSendJobId,
	enqueueRefundSendJob,
	refundSendJobId,
} from "@/core/queue/queues/jobs";
import { resetRedis } from "@/core/redis";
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
const BASE_URL = "https://merchant.example";

const ENV_OVERRIDES = {
	NODE_ENV: "development",
	SENLY_STUDIO: undefined,
	SENLY_SECRET:
		"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
	DARAJA_CONSUMER_KEY: "test-consumer-key",
	DARAJA_CONSUMER_SECRET: "test-consumer-secret",
	DARAJA_BUSINESS_SHORT_CODE: "174379",
	DARAJA_PASS_KEY: "test-pass-key",
	DARAJA_CALLBACK_TOKEN_SECRET: "a-test-secret-unique-to-the-store",
	DARAJA_INITIATOR_NAME: "tester",
	DARAJA_SECURITY_CREDENTIAL: "test-credential",
	DARAJA_INITIATOR_PASSWORD: "",
};

describe.skipIf(unavailable !== null)(
	"clocked payment in a process without test clocks (real PostgreSQL + Redis + worker)",
	() => {
		const savedEnv: Record<string, string | undefined> = {};
		let database: TestDatabase;
		let redis: TestRedis;
		let client: Redis;
		let senly: Payment<SenlyOptions>;

		const fetchSpy = vi
			.spyOn(globalThis, "fetch")
			.mockImplementation(async () => {
				throw new Error("Unexpected network call");
			});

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
		}, 120_000);
		const start = async (testClocks: boolean) => {
			if (testClocks) process.env.SENLY_STUDIO = "1";
			else delete process.env.SENLY_STUDIO;
			senly = createSenly<SenlyOptions>({
				testClocks,
				appName: "clocks-disabled-test",
				baseURL: BASE_URL,
				version: DEFAULT_VERSION,
				database: () => database.adapter,
				redis: ioRedisAdapter({ client }),
				providers: { daraja: daraja() },
				mode: "test",
				telemetry: { enabled: false },
			});
			return (await senly.$context).internalAdapter;
		};

		const restartWithoutClocks = async () => {
			await senly.close();
			resetRedis();
			return start(false);
		};

		afterEach(async () => {
			await senly?.close();
			resetRedis();
			await database.reset();
			expect(fetchSpy).not.toHaveBeenCalled();
		});

		afterAll(async () => {
			fetchSpy.mockRestore();
			resetRedis();
			client?.disconnect();
			await redis?.teardown();
			await database?.teardown();
			for (const [key, value] of Object.entries(savedEnv)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}, 120_000);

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

		const expectProcessedOnce = async (
			jobId: string,
			state: "completed" | "failed",
		) => {
			const queues = await requireQueues();
			await vi.waitFor(
				async () => {
					expect(await (await queues.payment.getJob(jobId))?.getState()).toBe(
						state,
					);
				},
				{ timeout: 10_000, interval: 100 },
			);
			expect((await queues.payment.getJob(jobId))?.attemptsMade).toBe(1);
		};

		it.each(["unsent", "outcome unknown"])(
			"fails only an unsent phone prompt without retrying or calling the provider (%s)",
			async (dispatch) => {
				const sent = dispatch === "outcome unknown";
				const internalAdapter = await start(true);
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
				const paymentMethod = await internalAdapter.createPaymentMethod({
					customer_id: customer.id,
					payer: { type: "phone", value: "+254708000003" },
					provider: "daraja",
				});
				const invoice = await internalAdapter.createInvoice({
					currency: "KES",
					customer_id: customer.id,
					collection_method: CollectionMethod.SEND_INVOICE,
				});
				await database.pool.query(
					`update invoices
				   set status = 'OPEN', number = 'INV-' || substr(md5(id::text), 1, 8), subtotal = 10000, total = 10000, amount_due = 10000,
				       finalized_at = now(), updated_at = now()
				 where id = $1`,
					[stripPrefix(invoice.id)],
				);

				const paid = await senly.invoices.pay(
					{ id: invoice.id, payment_method_id: paymentMethod.id },
					{ idempotencyKey: randomUUID() },
				);

				const pending = await internalAdapter.findPaymentIntentById(
					paid.payment_intent_id!,
				);
				if (!pending?.latest_attempt)
					throw new Error("Expected a queued phone prompt");
				const jobId = attemptSendJobId(pending.latest_attempt.id);
				expect(
					await (await requireQueues()).payment.getJob(jobId),
				).toBeDefined();
				if (sent) {
					await database.pool.query(
						"update payment_attempts set status = 'OUTCOME_UNKNOWN', sent_at = now() where id = $1",
						[stripPrefix(pending.latest_attempt.id)],
					);
				}
				const restarted = await restartWithoutClocks();
				await expectProcessedOnce(jobId, sent ? "completed" : "failed");
				const intent = await restarted.findPaymentIntentById(pending.id);
				if (!intent) throw new Error("Missing payment intent");
				if (sent) {
					expect(intent.latest_attempt?.status).toBe("OUTCOME_UNKNOWN");
					expect(intent.status).toBe(PaymentIntentStatus.PROCESSING);
					expect(
						await eventsFor(EventsEnum.PAYMENT_INTENT_FAILED, intent.id),
					).toHaveLength(0);
					return;
				}
				expect(intent.latest_attempt?.status).toBe("FAILED");
				expect(intent.status).toBe(PaymentIntentStatus.REQUIRES_CONFIRMATION);
				expect(intent.test_clock_id).toBe(clock.id);
				expect(intent.latest_attempt?.last_error).toMatchObject({
					type: "invalid_request_error",
					code: "test_clocks_disabled",
					message:
						"Test clocks are turned off, and this payment belongs to a test clock customer.",
					provider_code: null,
				});
				expect(
					await eventsFor(EventsEnum.PAYMENT_INTENT_FAILED, intent.id),
				).toHaveLength(1);
			},
			90_000,
		);

		it.each(["unsent", "outcome unknown", "receipt recorded"])(
			"fails only an unsent refund without retrying or calling the provider (%s)",
			async (dispatch) => {
				const sent = dispatch !== "unsent";
				const internalAdapter = await start(true);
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
					provider: "daraja",
				});
				await database.pool.query(
					`update payment_intents
				   set status = 'SUCCEEDED', completed_at = now(), test_clock_id = $2
				 where id = $1`,
					[stripPrefix(intent.id), stripPrefix(clock.id)],
				);
				await internalAdapter.updatePaymentIntent(intent.id, {
					provider_transaction_id: "SIMRCPT001",
				});
				const refundId = randomUUID();
				await database.pool.query(
					`insert into refunds
				   (currency, id, payment_intent_id, customer_id, amount, provider, status, test_clock_id, updated_at)
				 values ('KES', $1, $2, $3, 10000, 'daraja', 'PROCESSING', $4, now())`,
					[
						refundId,
						stripPrefix(intent.id),
						stripPrefix(customer.id),
						stripPrefix(clock.id),
					],
				);

				if (dispatch === "receipt recorded") {
					await database.pool.query(
						"update refunds set provider_receipt='REV0000123' where id=$1",
						[refundId],
					);
				} else if (sent) {
					await database.pool.query(
						"update refunds set send_status='outcome_unknown', sent_at=now() where id=$1",
						[refundId],
					);
				}
				await enqueueRefundSendJob(await requireQueues(), {
					refund_id: refundId,
				});
				const restarted = await restartWithoutClocks();
				await expectProcessedOnce(
					refundSendJobId(refundId),
					sent ? "completed" : "failed",
				);
				const refund = await restarted.findRefundById(refundId);
				if (!refund) throw new Error("Missing refund");
				if (sent) {
					expect(refund.status).toBe(RefundStatus.PROCESSING);
					expect(
						(await restarted.findRefundSendState(refund.id))?.send_status,
					).toBe(
						dispatch === "receipt recorded" ? "not_sent" : "outcome_unknown",
					);
					expect(
						await eventsFor(EventsEnum.REFUND_FAILED, refundId),
					).toHaveLength(0);
					return;
				}
				expect(refund.status).toBe(RefundStatus.FAILED);
				expect(refund.last_error).toMatchObject({
					type: "invalid_request_error",
					code: "test_clocks_disabled",
					provider_code: null,
				});

				expect(
					await eventsFor(EventsEnum.REFUND_FAILED, refundId),
				).toHaveLength(1);
			},
			90_000,
		);
	},
);
