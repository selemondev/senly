import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { WebHookStatus } from "@senly/shared";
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

import { stripPrefix } from "@/core/db/utils";
import {
	enqueueWebhookDelivery,
	webhookDeliveryJobData,
} from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import type { WorkerInstances } from "@/core/queue/workers/worker.config";
import { reconcileWebhookDeliveries } from "@/core/queue/workers/worker.config";
import type { InternalAdapter } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

import type { Receiver } from "./webhook-delivery-kit";
import {
	closeQueues,
	closeWorkers,
	deliveryRow,
	emitInvoicePaid,
	routeWebhooksTo,
	seedEndpoint,
	startReceiver,
	startWorkers,
	waitFor,
} from "./webhook-delivery-kit";

const skip = integrationUnavailableReason();
const MINUTE_SECONDS = 60;

const setDeliveryAge = (
	database: TestDatabase,
	deliveryId: string,
	seconds: number,
) =>
	database.pool.query(
		"update webhook_deliveries set updated_at = now() - make_interval(secs => $2) where id = $1",
		[stripPrefix(deliveryId), seconds],
	);

describe.skipIf(skip !== null)(
	"webhook delivery with two workers and a worker that stops mid-delivery (real BullMQ + PostgreSQL)",
	() => {
		setDefaultTimeout(300_000);
		let database: TestDatabase;
		let redis: TestRedis;
		let receiver: Receiver;
		const queueSets: InternalQueues[] = [];
		const workerSets: WorkerInstances[] = [];

		beforeAll(async () => {
			database = await createTestDatabase();
			redis = await createTestRedis();
			receiver = await startReceiver();
		}, 120_000);

		afterAll(async () => {
			await Promise.all(workerSets.map((set) => closeWorkers(set, true)));
			await Promise.all(queueSets.map((set) => closeQueues(set)));
			await receiver?.close();
			await redis?.teardown();
			await database?.teardown();
		});

		beforeEach(async () => {
			await database.reset();
			receiver.requests.length = 0;
			receiver.answer = () => ({ status: 200 });
			routeWebhooksTo(receiver);
		}, 60_000);

		afterEach(async () => {
			vi.restoreAllMocks();
			await Promise.all(
				workerSets.splice(0).map((set) => closeWorkers(set, true)),
			);
			await Promise.all(queueSets.splice(0).map((set) => closeQueues(set)));
		}, 60_000);

		const newQueues = (label: string) => {
			const prefix = `test-webhook-${label}-${randomUUID().slice(0, 8)}`;
			const queues = createQueues({ connection: redis.connection, prefix });
			queueSets.push(queues);
			return { prefix, queues };
		};

		const newWorkers = async (
			prefix: string,
			queues: InternalQueues,
			internalAdapter?: InternalAdapter,
		) => {
			const workers = await startWorkers({
				database,
				connection: redis.connection,
				prefix,
				queues,
				internalAdapter,
			});
			workerSets.push(workers);
			return workers;
		};

		it("two workers that claim one delivery send exactly one request to the receiver", async () => {
			const loaded: string[] = [];
			const bothLoaded = Promise.withResolvers<void>();
			const racing = (): InternalAdapter => ({
				...database.internalAdapter,
				findWebhookDeliveryForSend: async (deliveryId) => {
					const found =
						await database.internalAdapter.findWebhookDeliveryForSend(
							deliveryId,
						);
					loaded.push(deliveryId);
					if (loaded.length >= 2) bothLoaded.resolve();
					await bothLoaded.promise;
					return found;
				},
			});
			const first = newQueues("race-a");
			const second = newQueues("race-b");
			await newWorkers(first.prefix, first.queues, racing());
			await newWorkers(second.prefix, second.queues, racing());
			receiver.answer = () => ({ status: 200, delayMs: 500 });

			await seedEndpoint(database);
			const { deliveries } = await emitInvoicePaid(database);
			const delivery = deliveries[0];
			if (!delivery) throw new Error("the event created no delivery");
			await Promise.all([
				enqueueWebhookDelivery(first.queues, webhookDeliveryJobData(delivery)),
				enqueueWebhookDelivery(second.queues, webhookDeliveryJobData(delivery)),
			]);

			await waitFor(
				() =>
					Promise.all([
						first.queues.webhook.getJobState(`wh-${delivery.id}`),
						second.queues.webhook.getJobState(`wh-${delivery.id}`),
					]),
				(states) => states.every((state) => state === "completed"),
				{ timeoutMs: 30_000, label: "both workers to finish their job" },
			);
			await waitFor(
				() => deliveryRow(database, delivery.id),
				(row) => row.status === WebHookStatus.SUCCEEDED,
				{ timeoutMs: 15_000, label: "delivery SUCCEEDED" },
			);
			await delay(1_000);

			expect(loaded).toHaveLength(2);
			expect(receiver.requests).toHaveLength(1);
			expect(await deliveryRow(database, delivery.id)).toMatchObject({
				status: WebHookStatus.SUCCEEDED,
				attempts: 1,
			});
		}, 90_000);

		it("a worker whose attempt count is stale when it claims sends nothing", async () => {
			const stale: InternalAdapter = {
				...database.internalAdapter,
				findWebhookDeliveryForSend: async (deliveryId) => {
					const found =
						await database.internalAdapter.findWebhookDeliveryForSend(
							deliveryId,
						);
					await database.pool.query(
						"update webhook_deliveries set attempts = attempts + 1 where id = $1",
						[stripPrefix(deliveryId)],
					);
					return found;
				},
			};
			const { prefix, queues } = newQueues("stale");
			await newWorkers(prefix, queues, stale);

			await seedEndpoint(database);
			const { deliveries } = await emitInvoicePaid(database);
			const delivery = deliveries[0];
			if (!delivery) throw new Error("the event created no delivery");
			await enqueueWebhookDelivery(queues, webhookDeliveryJobData(delivery));
			await waitFor(
				() => queues.webhook.getJobState(`wh-${delivery.id}`),
				(state) => state === "completed",
				{ timeoutMs: 30_000, label: "the job to finish" },
			);

			expect(receiver.requests).toHaveLength(0);
			expect(await deliveryRow(database, delivery.id)).toMatchObject({
				status: WebHookStatus.PENDING,
				attempts: 1,
			});
		}, 90_000);

		describe("a worker that stops after the receiver answered 200 and before the result is saved", () => {
			type CrashOutcome = {
				requests: Receiver["requests"];
				deliveryId: string;
				stateBeforeReclaim: string;
				stateAfterEarlyReconcile: string;
				requestsAfterEarlyReconcile: number;
				finalStatus: string;
			};
			const outcome: CrashOutcome = {
				requests: [],
				deliveryId: "",
				stateBeforeReclaim: "",
				stateAfterEarlyReconcile: "",
				requestsAfterEarlyReconcile: 0,
				finalStatus: "",
			};

			beforeAll(async () => {
				await database.reset();
				receiver.requests.length = 0;
				receiver.answer = () => ({ status: 200 });
				routeWebhooksTo(receiver);

				const saveReached = Promise.withResolvers<void>();
				const dying: InternalAdapter = {
					...database.internalAdapter,
					updateWebhookDeliveryStatusIfCurrent: async (...args) => {
						if (args[2].status === WebHookStatus.SUCCEEDED) {
							saveReached.resolve();
							return new Promise<never>(() => {});
						}
						return database.internalAdapter.updateWebhookDeliveryStatusIfCurrent(
							...args,
						);
					},
				};
				const { prefix, queues } = newQueues("crash");
				const crashing = await newWorkers(prefix, queues, dying);

				await seedEndpoint(database);
				const { deliveries } = await emitInvoicePaid(database, queues);
				const delivery = deliveries[0];
				if (!delivery) throw new Error("the event created no delivery");
				outcome.deliveryId = delivery.id;
				await saveReached.promise;
				await closeWorkers(crashing, true);
				workerSets.splice(workerSets.indexOf(crashing), 1);
				outcome.stateBeforeReclaim = (
					await deliveryRow(database, delivery.id)
				).status;

				await newWorkers(prefix, queues);
				await waitFor(
					() => queues.webhook.getJobState(`wh-${delivery.id}`),
					(state) => state === "completed" || state === "failed",
					{
						timeoutMs: 150_000,
						intervalMs: 1_000,
						label: "the interrupted job to be recovered",
					},
				);

				await setDeliveryAge(database, delivery.id, 9 * MINUTE_SECONDS);
				await reconcileWebhookDeliveries(database.internalAdapter, queues);
				await delay(1_500);
				outcome.stateAfterEarlyReconcile = (
					await deliveryRow(database, delivery.id)
				).status;
				outcome.requestsAfterEarlyReconcile = receiver.requests.length;

				await setDeliveryAge(database, delivery.id, 10 * MINUTE_SECONDS + 30);
				await reconcileWebhookDeliveries(database.internalAdapter, queues);
				await waitFor(
					() => deliveryRow(database, delivery.id),
					(row) => row.status === WebHookStatus.SUCCEEDED,
					{ timeoutMs: 30_000, label: "the resend to be recorded" },
				);
				outcome.finalStatus = (await deliveryRow(database, delivery.id)).status;
				outcome.requests = [...receiver.requests];
			}, 280_000);

			it("sends one more request about 10 minutes later with the same webhook-id", () => {
				expect(outcome.stateBeforeReclaim).toBe(WebHookStatus.PROCESSING);
				expect(outcome.stateAfterEarlyReconcile).toBe(WebHookStatus.PROCESSING);
				expect(outcome.requestsAfterEarlyReconcile).toBe(1);
				expect(outcome.requests).toHaveLength(2);
				expect(outcome.requests[1]?.headers["webhook-id"]).toBe(
					outcome.deliveryId,
				);
				expect(outcome.requests[1]?.headers["webhook-id"]).toBe(
					outcome.requests[0]?.headers["webhook-id"],
				);
				expect(outcome.finalStatus).toBe(WebHookStatus.SUCCEEDED);
			});

			it("the resend carries a higher attempt number than the first send", () => {
				const attempts = outcome.requests.map((request) =>
					Number(request.headers["senly-attempt"]),
				);
				expect(attempts).toHaveLength(2);
				expect(attempts[1]).toBeGreaterThan(attempts[0] ?? Number.NaN);
				expect(attempts).toEqual([1, 2]);
			});
		});
	},
);
