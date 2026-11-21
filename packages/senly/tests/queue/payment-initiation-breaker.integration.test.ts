import { randomUUID } from "node:crypto";

import { ApiError } from "@senly/errors";
import {
	Currency,
	PaymentIntentStatus,
	PaymentProviders,
	RefundStatus,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	describe,
	expect,
	test,
	vi,
	setDefaultTimeout,
} from "vitest";

import {
	createProviderCircuitBreakers,
	DARAJA_BREAKER_RESET_MS,
} from "@/core/circuit-breaker";
import { stripPrefix } from "@/core/db/utils";
import { initiationAttempt } from "@/core/payments/initiation-attempt";
import { PaymentProgress } from "@/core/payments/progress-events";
import { createDarajaProvider } from "@/core/payments/providers/daraja-provider";
import { ProviderRegistry } from "@/core/payments/registry";
import type { DarajaClient } from "@/core/providers/daraja/types";
import {
	enqueuePaymentInitiation,
	enqueueRefundInitiation,
} from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import type { WorkerInstances } from "@/core/queue/workers/worker.config";
import {
	createWorkers,
	REVERSAL_BREAKER_WAIT_CAP_MS,
	shutdownWorkers,
	STK_BREAKER_WAIT_CAP_MS,
} from "@/core/queue/workers/worker.config";
import type { PaymentIntentResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

describe.skipIf(integrationUnavailableReason() !== null)(
	"Daraja jobs refused by an open breaker (real PostgreSQL + BullMQ)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let workers: WorkerInstances;
		const breakers = createProviderCircuitBreakers();
		const stkPush = vi.fn();
		const reversalRequest = vi.fn();
		const darajaClient = { stkPush, reversalRequest } as never as DarajaClient;
		const emitted: string[] = [];
		const loggedError = vi.fn();

		const failedWithHookSettled = async <
			TJob extends { id?: string; getState: () => Promise<string> },
		>(
			enqueue: () => Promise<TJob>,
		) => {
			type FailedListener = (...args: unknown[]) => unknown;
			// SAFETY: BullMQ's typed `listeners("failed")` returns the handlers registered with `on("failed")`.
			const hooks = workers.payment.listeners("failed") as FailedListener[];
			const hookRuns: unknown[] = [];
			const observed: FailedListener = (...args) => {
				for (const hook of hooks) hookRuns.push(hook(...args));
			};
			for (const hook of hooks) workers.payment.off("failed", hook);
			workers.payment.on("failed", observed);
			loggedError.mockClear();
			try {
				const job = await enqueue();
				await vi.waitFor(
					async () => {
						expect(await job.getState()).toBe("failed");
						expect(hookRuns.length).toBeGreaterThan(0);
					},
					{ timeout: 10_000 },
				);
				await Promise.all(hookRuns);
				return job;
			} finally {
				workers.payment.off("failed", observed);
				for (const hook of hooks) workers.payment.on("failed", hook);
			}
		};

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			const prefix = `test-breaker-${Math.trunc(process.hrtime()[1]).toString(36)}`;
			queues = createQueues({ connection: redis.connection, prefix });
			breakers.darajaFn.open();
			const paymentRegistry = new ProviderRegistry().register(
				createDarajaProvider(darajaClient),
			);
			// SAFETY: the STK and reversal jobs read only these context fields.
			workers = createWorkers({
				context: {
					options: { version: DEFAULT_VERSION },
					version: DEFAULT_VERSION,
					appName: "test",
					baseURL: "https://merchant.example.com",
					tunnelURL: "",
					adapter: kit.adapter,
					internalAdapter: kit.internalAdapter,
					internalQueues: queues,
					runtimeEvents: {
						emit: <T extends { type: string }>(event: T) => {
							emitted.push(event.type);
							return event;
						},
					},
					plugins: [],
					pluginEvents: {},
					logger: {
						debug: () => {},
						info: () => {},
						warn: () => {},
						error: loggedError,
					},
					paymentRegistry,
				} as unknown as PaymentContext,
				connection: redis.connection,
				prefix,
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				darajaClient,
				breakers,
				queues,
				apiVersion: DEFAULT_VERSION,
				webhookSecret: "test_webhook_secret",
			});
			await workers.payment.waitUntilReady();
		}, 120_000);

		afterAll(async () => {
			if (workers) await shutdownWorkers(workers);
			breakers.darajaFn.shutdown();
			breakers.webhook.shutdown();
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await kit?.teardown();
		});

		let customers = 0;
		const createCustomer = () =>
			kit.internalAdapter.createCustomer({
				email: `breaker-${randomUUID()}@example.com`,
				first_name: "Achieng",
				phone_number: `+25471234560${(customers += 1)}`,
			});

		const createIntent = async () => {
			const customer = await createCustomer();
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 10_000,
				currency: Currency.KES,
				phone_number: "+254712345678",
				customer_id: customer.id,
				provider: PaymentProviders.DARAJA,
			});
			return { customer, intent };
		};

		const createProcessingIntent = async () => {
			const { intent } = await createIntent();
			const confirmed = await kit.internalAdapter.confirmPaymentIntent(
				intent.id,
			);
			return { intent: confirmed! };
		};

		const stkJobData = (intent: PaymentIntentResponse) => ({
			payment_intent_id: intent.id,
			initiation_attempt: initiationAttempt(intent),
			provider: PaymentProviders.DARAJA,
			provider_account_id: "daraja",
			phone_number: "254712345678",
			amount: 10_000,
			currency: "KES" as const,
		});

		const createProcessingRefund = async () => {
			const { customer, intent } = await createIntent();
			await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{
					status: PaymentIntentStatus.SUCCEEDED,
					provider_transaction_id: `SLK${randomUUID().slice(0, 7).toUpperCase()}`,
					completed_at: new Date(),
				},
			);
			const created = await kit.internalAdapter.createRefund({
				payment_intent_id: intent.id,
				customer_id: customer.id,
				amount: 4_000,
				currency: Currency.KES,
				provider: PaymentProviders.DARAJA,
			});
			await kit.internalAdapter.updateRefundStatusIfCurrent(
				created.id,
				[RefundStatus.PENDING],
				{ status: RefundStatus.PROCESSING },
			);
			return created;
		};

		const refundJobData = (refundId: string) => ({
			refund_id: refundId,
			provider: PaymentProviders.DARAJA,
			provider_account_id: "daraja",
		});

		test("an STK job is delayed for the breaker reset time with no attempt used, no last_error and no prompt events, then sends one prompt_requested", async () => {
			breakers.darajaFn.open();
			emitted.length = 0;
			const { intent } = await createProcessingIntent();
			const before = Date.now();
			const job = await enqueuePaymentInitiation(queues, stkJobData(intent));

			await vi.waitFor(
				async () => expect(await job.getState()).toBe("delayed"),
				{ timeout: 10_000 },
			);

			const delayed = await queues.payment.getJob(job.id!);
			const stored = await kit.internalAdapter.findPaymentIntentById(intent.id);
			expect(delayed?.attemptsMade).toBe(0);
			expect(delayed!.timestamp + delayed!.delay).toBeGreaterThanOrEqual(
				before + DARAJA_BREAKER_RESET_MS,
			);
			expect(stkPush).not.toHaveBeenCalled();
			expect(stored?.last_error ?? null).toBeNull();
			expect(stored?.status).toBe(intent.status);
			expect(stored?.provider_metadata).not.toHaveProperty(
				"initiation_sent_attempt",
			);
			expect(emitted).not.toContain(PaymentProgress.PROMPT_REJECTED);
			expect(emitted).not.toContain(PaymentProgress.PROMPT_REQUESTED);

			breakers.darajaFn.close();
			stkPush.mockResolvedValueOnce({
				MerchantRequestID: "mr_breaker",
				CheckoutRequestID: "ws_CO_breaker",
				ResponseCode: "0",
				ResponseDescription: "Success",
				CustomerMessage: "Success",
			});
			await delayed!.promote();
			await vi.waitFor(
				async () => expect(await job.getState()).toBe("completed"),
				{ timeout: 10_000 },
			);

			expect(stkPush).toHaveBeenCalledTimes(1);
			expect(
				emitted.filter((type) => type === PaymentProgress.PROMPT_REQUESTED),
			).toHaveLength(1);
			expect(emitted).toContain(PaymentProgress.PROMPT_ACCEPTED);
			expect(emitted).not.toContain(PaymentProgress.PROMPT_REJECTED);
		});

		test("an STK job older than its breaker wait cap uses an attempt and fails with provider_unavailable", async () => {
			breakers.darajaFn.open();
			stkPush.mockClear();
			const { intent } = await createProcessingIntent();
			const job = await failedWithHookSettled(() =>
				enqueuePaymentInitiation(queues, stkJobData(intent), {
					timestamp: Date.now() - STK_BREAKER_WAIT_CAP_MS - 1_000,
					attempts: 1,
				}),
			);

			const failed = await queues.payment.getJob(job.id!);
			const stored = await kit.internalAdapter.findPaymentIntentById(intent.id);
			expect(failed?.attemptsMade).toBe(1);
			expect(stkPush).not.toHaveBeenCalled();
			expect(stored?.status).toBe(PaymentIntentStatus.FAILED);
			expect(stored?.last_error?.code).toBe("provider_unavailable");
		});

		test("a refund reversal is delayed for the breaker reset time with no attempt used, then reverses once when the breaker closes", async () => {
			breakers.darajaFn.open();
			const created = await createProcessingRefund();
			const before = Date.now();
			const job = await enqueueRefundInitiation(
				queues,
				refundJobData(created.id),
			);

			await vi.waitFor(
				async () => expect(await job.getState()).toBe("delayed"),
				{ timeout: 10_000 },
			);

			const delayed = await queues.payment.getJob(job.id!);
			const refund = await kit.internalAdapter.findRefundById(created.id);
			expect(delayed?.attemptsMade).toBe(0);
			expect(delayed!.timestamp + delayed!.delay).toBeGreaterThanOrEqual(
				before + DARAJA_BREAKER_RESET_MS,
			);
			expect(reversalRequest).not.toHaveBeenCalled();
			expect(refund?.status).toBe(RefundStatus.PROCESSING);
			expect(refund?.last_error ?? null).toBeNull();

			breakers.darajaFn.close();
			reversalRequest.mockResolvedValueOnce({
				OriginatorConversationID: "occ_breaker",
				ConversationID: "AG_breaker",
				ResponseCode: "0",
				ResponseDescription: "Accept the service request successfully.",
			});
			await delayed!.promote();
			await vi.waitFor(
				async () => expect(await job.getState()).toBe("completed"),
				{ timeout: 10_000 },
			);

			const reversed = await kit.internalAdapter.findRefundById(created.id);
			expect(reversalRequest).toHaveBeenCalledTimes(1);
			expect(reversed?.status).toBe(RefundStatus.PROCESSING);
			expect(reversed?.provider_reference).toBe("occ_breaker");
			expect(reversed?.last_error ?? null).toBeNull();
		});

		test("a refund reversal older than its breaker wait cap uses an attempt and fails the refund with provider_unavailable", async () => {
			breakers.darajaFn.open();
			reversalRequest.mockClear();
			const created = await createProcessingRefund();
			const job = await failedWithHookSettled(() =>
				enqueueRefundInitiation(queues, refundJobData(created.id), {
					timestamp: Date.now() - REVERSAL_BREAKER_WAIT_CAP_MS - 1_000,
					attempts: 1,
				}),
			);

			const failed = await queues.payment.getJob(job.id!);
			const refund = await kit.internalAdapter.findRefundById(created.id);
			expect(failed?.attemptsMade).toBe(1);
			expect(reversalRequest).not.toHaveBeenCalled();
			expect(refund?.status).toBe(RefundStatus.FAILED);
			expect(refund?.last_error?.code).toBe("provider_unavailable");
		});

		test("a refused STK push for an attempt a newer confirm replaced leaves the new attempt PROCESSING", async () => {
			breakers.darajaFn.close();
			stkPush.mockReset();
			const { intent } = await createProcessingIntent();
			const newAttempt = randomUUID();
			stkPush.mockImplementationOnce(async () => {
				await kit.pool.query(
					`update payment_intents set provider_metadata = jsonb_build_object(
						'initiation_attempt', $2::text,
						'initiation_sent_attempt', $2::text,
						'initiation_sent_at', now()::text
					) where id = $1`,
					[stripPrefix(intent.id), newAttempt],
				);
				throw Object.assign(
					new ApiError("Invalid PhoneNumber", "invalid_phone_number", 400),
					{ context: { provider_code: "400.002.02" } },
				);
			});
			await failedWithHookSettled(() =>
				enqueuePaymentInitiation(queues, stkJobData(intent), { attempts: 3 }),
			);
			const stored = await kit.internalAdapter.findPaymentIntentById(intent.id);
			const { rows } = await kit.pool.query(
				"select id from events where type = 'payment_intent.failed' and object_id = $1",
				[stripPrefix(intent.id)],
			);

			expect({
				status: stored?.status,
				error: stored?.last_error ?? null,
				claimed: // SAFETY: the initiation claim is stored in the intent's provider_metadata JSON.
					(
						stored?.provider_metadata as
							| { initiation_sent_attempt?: number }
							| null
							| undefined
					)?.initiation_sent_attempt,
				failedEvents: rows.length,
				hookErrors: loggedError.mock.calls.filter(
					([, fields]) =>
						(fields as { details?: { operation?: string } } | undefined)
							?.details?.operation === "payment_job_failed",
				),
			}).toEqual({
				status: PaymentIntentStatus.PROCESSING,
				error: null,
				claimed: newAttempt,
				failedEvents: 0,
				hookErrors: [],
			});
		});
	},
);
