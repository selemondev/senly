import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";

import { ApiError } from "@senly/errors";
import { Currency, PaymentIntentStatus, RefundStatus } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import {
	currentPromptRound,
	readAttemptRound,
} from "@/core/payments/attempts/attempt-rounds";
import { PaymentProgress } from "@/core/payments/progress-events";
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
import {
	createDarajaBreakers,
	createTestDarajaAdapter,
	DARAJA_BREAKER_RESET_MS,
	darajaBreaker,
	shutdownBreakers,
} from "@/test-support/daraja";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

import { seedStkRound } from "../support/stk-prompt-attempts";

describe.skipIf(integrationUnavailableReason() !== null)(
	"Daraja jobs refused by an open breaker (real PostgreSQL + BullMQ)",
	() => {
		setDefaultTimeout(60_000);
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let workers: WorkerInstances;
		const stkPush = vi.fn();
		const reversalRequest = vi.fn();
		const darajaAdapter = createTestDarajaAdapter({ stkPush, reversalRequest });
		const breakers = createDarajaBreakers(darajaAdapter);
		const breaker = darajaBreaker(breakers);
		const emitted: string[] = [];
		const loggedError = vi.fn();

		const failedWithHookSettled = async <
			TJob extends { id?: string; getState: () => Promise<string> },
		>(
			enqueue: () => Promise<TJob>,
		) => {
			type FailedListener = (...args: unknown[]) => void | Promise<void>;
			// SAFETY: BullMQ's typed `listeners("failed")` returns the handlers registered with `on("failed")`.
			const hooks = workers.payment.listeners("failed") as FailedListener[];
			const hookRuns: Array<void | Promise<void>> = [];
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
			breaker.open();
			const paymentRegistry = breakers.providers;
			workers = createWorkers({
				context: partialFake<PaymentContext>({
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
						info: () => {},
						warn: () => {},
						error: loggedError,
					},
					paymentRegistry,
				}),
				connection: redis.connection,
				prefix,
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				darajaAdapter,
				breakers,
				queues,
				apiVersion: DEFAULT_VERSION,
				webhookSecret: "test_webhook_secret",
			});
			await workers.payment.waitUntilReady();
		}, 120_000);

		afterAll(async () => {
			if (workers) await shutdownWorkers(workers);
			shutdownBreakers(breakers);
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
				provider: "DARAJA",
			});
			return { customer, intent };
		};

		const createProcessingIntent = async () => {
			const { intent } = await createIntent();
			const confirmed = await kit.internalAdapter.confirmPaymentIntent(
				intent.id,
			);
			return {
				intent: confirmed!,
				round: currentPromptRound(
					await readAttemptRound(kit.internalAdapter, intent.id),
				)!,
			};
		};

		const stkJobData = (intent: PaymentIntentResponse, round: string) => ({
			payment_intent_id: intent.id,
			initiation_attempt: round,
			provider: "DARAJA",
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
				provider: "DARAJA",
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
			provider: "DARAJA",
			provider_account_id: "daraja",
		});

		test("an STK job is delayed for the breaker reset time with no attempt used, no last_error and no prompt events, then sends one prompt_requested", async () => {
			breaker.open();
			emitted.length = 0;
			const { intent, round } = await createProcessingIntent();
			const before = Date.now();
			const job = await enqueuePaymentInitiation(
				queues,
				stkJobData(intent, round),
			);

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
			expect(stored?.latest_attempt?.last_error ?? null).toBeNull();
			expect(stored?.status).toBe(intent.status);
			expect(
				await kit.internalAdapter.listPaymentAttemptsForIntent(intent.id),
			).toMatchObject([{ status: "STARTED", sent_at: null }]);
			expect(emitted).not.toContain(PaymentProgress.PROMPT_REJECTED);
			expect(emitted).not.toContain(PaymentProgress.PROMPT_REQUESTED);

			breaker.close();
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

		test("an STK job older than its breaker wait cap uses an attempt, fails its released attempt with provider_unavailable and returns the payment for confirmation", async () => {
			breaker.open();
			stkPush.mockClear();
			const { intent, round } = await createProcessingIntent();
			const job = await failedWithHookSettled(() =>
				enqueuePaymentInitiation(queues, stkJobData(intent, round), {
					timestamp: Date.now() - STK_BREAKER_WAIT_CAP_MS - 1_000,
					attempts: 1,
				}),
			);

			const failed = await queues.payment.getJob(job.id!);
			const stored = await kit.internalAdapter.findPaymentIntentById(intent.id);
			expect(failed?.attemptsMade).toBe(1);
			expect(stkPush).not.toHaveBeenCalled();
			expect(stored?.status).toBe(PaymentIntentStatus.REQUIRES_CONFIRMATION);
			expect(stored?.latest_attempt?.last_error?.code).toBe(
				"provider_unavailable",
			);
			expect(
				await kit.internalAdapter.listPaymentAttemptsForIntent(intent.id),
			).toMatchObject([
				{
					status: "FAILED",
					sent_at: null,
					last_error: { code: "provider_unavailable" },
				},
			]);
		});

		test("a refund reversal is delayed for the breaker reset time with no attempt used, then reverses once when the breaker closes", async () => {
			breaker.open();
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

			breaker.close();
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
			breaker.open();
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
			breaker.close();
			stkPush.mockReset();
			const { intent, round } = await createProcessingIntent();
			let newRound: string | undefined;
			stkPush.mockImplementationOnce(async () => {
				newRound = await seedStkRound(kit, intent.id);
				await kit.pool.query(
					"update payment_attempts set sent_at = now() where id = $1",
					[stripPrefix(newRound)],
				);
				throw Object.assign(
					new ApiError("Invalid PhoneNumber", "invalid_phone_number", 400),
					{ context: { provider_code: "400.002.02" } },
				);
			});
			await failedWithHookSettled(() =>
				enqueuePaymentInitiation(queues, stkJobData(intent, round), {
					attempts: 3,
				}),
			);
			const stored = await kit.internalAdapter.findPaymentIntentById(intent.id);
			const { rows } = await kit.pool.query(
				"select id from events where type = 'payment_intent.failed' and object_id = $1",
				[stripPrefix(intent.id)],
			);

			expect({
				status: stored?.status,
				error: stored?.latest_attempt?.last_error ?? null,
				round: currentPromptRound(
					await readAttemptRound(kit.internalAdapter, intent.id),
				),
				failedEvents: rows.length,
				hookErrors: loggedError.mock.calls.filter(([, fields]) => {
					// SAFETY: logger.error receives an optional metadata object with details.operation.
					const meta = fields as
						| { details?: { operation?: string } }
						| undefined;
					return meta?.details?.operation === "payment_job_failed";
				}),
			}).toEqual({
				status: PaymentIntentStatus.PROCESSING,
				error: null,
				round: newRound,
				failedEvents: 0,
				hookErrors: [],
			});
		});
	},
);
