import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { WebHookStatus } from "@senly/shared";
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
import * as z from "zod";

import { createSenly } from "@/core/init";
import { createQueues } from "@/core/queue/queues/queue.config";
import { registerScheduledJobs } from "@/core/queue/scheduler";
import type { WorkerInstances } from "@/core/queue/workers/worker.config";
import { resetRedis } from "@/core/redis";
import { RATE_LIMIT_REDIS_RETRY_MS } from "@/core/redis/store";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import type { OwnedRedis, Receiver } from "./webhook-delivery-kit";
import {
	callbackContext,
	closeQueues,
	closeWorkers,
	deliveryRow,
	invoicePaidDeliveryCounts,
	invoiceRow,
	routeWebhooksTo,
	seedEndpoint,
	seedPayableInvoice,
	settleCallback,
	startOwnedRedis,
	startReceiver,
	startWorkers,
	waitFor,
} from "./webhook-delivery-kit";

const skip = integrationUnavailableReason();

const RECONCILE_INTERVAL_MS = 60_000;
const RECONCILE_SLACK_MS = 15_000;
const ANSWER_BOUND_MS = 2_000;
const BASE_URL = "http://localhost:3000";
const SECRET =
	"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a";
const ENV_OVERRIDES = {
	NODE_ENV: "development",
	SENLY_SECRET: SECRET,
	DARAJA_CONSUMER_KEY: "test-consumer-key",
	DARAJA_CONSUMER_SECRET: "test-consumer-secret",
	DARAJA_BUSINESS_SHORT_CODE: "174379",
	DARAJA_PASS_KEY: "test-pass-key",
} satisfies Record<string, string>;

const ValidateResponseSchema = z.object({
	valid: z.boolean().optional(),
	code: z.string().optional(),
});

describe.skipIf(skip !== null)(
	"webhook delivery and rate-limited requests while Redis is down (real PostgreSQL + Redis)",
	() => {
		setDefaultTimeout(300_000);
		let database: TestDatabase;
		let redis: OwnedRedis;
		let receiver: Receiver;
		let queues: InternalQueues;
		let workers: WorkerInstances;
		const queueErrors: Error[] = [];
		const savedEnv: Record<string, string | undefined> = {};

		beforeAll(async () => {
			for (const [key, value] of Object.entries(ENV_OVERRIDES)) {
				savedEnv[key] = process.env[key];
				process.env[key] = value;
			}
			database = await createTestDatabase();
			redis = await startOwnedRedis();
			receiver = await startReceiver();
			const prefix = `test-webhook-outage-${randomUUID().slice(0, 8)}`;
			queues = createQueues({ connection: redis.connection, prefix });
			for (const queue of Object.values(queues)) {
				queue.on("error", (error: Error) => queueErrors.push(error));
			}
			workers = await startWorkers({
				database,
				connection: redis.connection,
				prefix,
				queues,
			});
		}, 120_000);

		afterAll(async () => {
			try {
				await redis?.start();
			} catch {}
			await closeWorkers(workers, true);
			await closeQueues(queues);
			await receiver?.close();
			redis?.teardown();
			await database?.teardown();
			for (const [key, value] of Object.entries(savedEnv)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}, 120_000);

		beforeEach(async () => {
			await database.reset();
			receiver.requests.length = 0;
			receiver.answer = () => ({ status: 200 });
			routeWebhooksTo(receiver);
		}, 60_000);

		afterEach(() => {
			vi.restoreAllMocks();
		});

		it("an invoice paid while Redis is down is saved, and its invoice.paid delivery goes out once within about 60 seconds after Redis returns", async () => {
			await seedEndpoint(database);
			const scenario = await seedPayableInvoice(database);
			const context = callbackContext(database, queues);
			await registerScheduledJobs(queues);

			queueErrors.length = 0;
			redis.stop();
			await waitFor(
				() => queueErrors.length,
				(count) => count > 0,
				{
					timeoutMs: 20_000,
					label: "the queue connection to notice the outage",
				},
			);

			await Promise.race([
				settleCallback(database, context, scenario.job),
				delay(30_000).then(() => {
					throw new Error("the paid notice hung for 30 s while Redis was down");
				}),
			]);

			expect(await invoiceRow(database, scenario.invoiceId)).toMatchObject({
				status: "PAID",
				amount_paid: 150_000,
				amount_due: 0,
			});
			const counts = await invoicePaidDeliveryCounts(
				database,
				scenario.invoiceId,
			);
			expect(Object.values(counts)).toEqual([1]);
			const { rows } = await database.pool.query<{
				id: string;
				status: string;
			}>(
				`select d.id::text as id, d.status
				   from webhook_deliveries d join events e on e.id = d.event_id
				  where e.type = 'invoice.paid' and e.object_id = $1`,
				[scenario.invoiceId],
			);
			expect(rows.map((row) => row.status)).toEqual([WebHookStatus.PENDING]);
			expect(receiver.requests).toHaveLength(0);

			await redis.start();
			const redisBackAt = Date.now();
			await waitFor(
				() => receiver.requests.length,
				(count) => count >= 1,
				{
					timeoutMs: RECONCILE_INTERVAL_MS + RECONCILE_SLACK_MS,
					intervalMs: 250,
					label: "the invoice.paid delivery after Redis returned",
				},
			);
			const delivered = receiver.requests[0];
			expect((delivered?.receivedAt ?? 0) - redisBackAt).toBeLessThanOrEqual(
				RECONCILE_INTERVAL_MS + RECONCILE_SLACK_MS,
			);
			const deliveryId = rows[0]?.id ?? "";
			await waitFor(
				() => deliveryRow(database, deliveryId),
				(row) => row.status === WebHookStatus.SUCCEEDED,
				{ timeoutMs: 15_000, label: "delivery SUCCEEDED" },
			);
			await delay(3_000);

			expect(receiver.requests).toHaveLength(1);
			expect(JSON.parse(delivered?.body ?? "{}")).toMatchObject({
				type: "invoice.paid",
				object_id: scenario.invoiceId,
			});
			expect(await deliveryRow(database, deliveryId)).toMatchObject({
				status: WebHookStatus.SUCCEEDED,
				attempts: 1,
			});
		}, 240_000);

		describe("a rate-limited API request", () => {
			let senly: Payment<SenlyOptions>;
			let client: Redis;
			const pending: Promise<unknown>[] = [];

			beforeAll(async () => {
				client = new Redis({
					host: redis.host,
					port: redis.port,
					lazyConnect: true,
				});
				client.on("error", () => {});
				await client.connect();
				resetRedis();
				senly = createSenly<SenlyOptions>({
					appName: "webhook-redis-outage",
					baseURL: BASE_URL,
					version: DEFAULT_VERSION,
					database: () => database.adapter,
					redis: ioRedisAdapter({ client }),
					trustedIpHeaders: ["x-forwarded-for"],
				});
				await senly.$context;
			}, 120_000);

			afterAll(async () => {
				try {
					await redis.start();
				} catch {}
				await Promise.race([Promise.allSettled(pending), delay(30_000)]);
				await senly?.close();
				resetRedis();
				client?.disconnect();
			}, 120_000);

			const validate = () =>
				senly.handler(
					new Request(`${BASE_URL}/api/billing/license_keys/validate`, {
						method: "POST",
						headers: {
							"content-type": "application/json",
							"x-forwarded-for": "203.0.113.9",
						},
						body: JSON.stringify({ key: "lk_unknown" }),
					}),
				);

			it("is let through and gets its normal answer within 2 seconds while Redis is down, never a hang or an unhandled error", async () => {
				await redis.start().catch(() => {});
				const warmUp = await validate();
				expect(warmUp.headers.get("x-ratelimit-limit")).toBe("1000");
				const normal = ValidateResponseSchema.parse(await warmUp.json());

				redis.stop();
				await waitFor(
					() => client.status,
					(status) => status !== "ready",
					{
						timeoutMs: 20_000,
						label: "the application's Redis client to notice the outage",
					},
				);

				const started = performance.now();
				const request = (async () => {
					try {
						return { kind: "answered" as const, response: await validate() };
					} catch (error) {
						return { kind: "rejected" as const, error };
					}
				})();
				pending.push(request);
				const outcome = await Promise.race([
					request,
					delay(ANSWER_BOUND_MS).then(() => ({ kind: "hung" as const })),
				]);
				const elapsedMs = performance.now() - started;
				expect(outcome.kind).toBe("answered");
				expect(elapsedMs).toBeLessThan(ANSWER_BOUND_MS);
				if (outcome.kind === "answered") {
					const answer = ValidateResponseSchema.parse(
						await outcome.response.json(),
					);
					expect(outcome.response.status).toBe(warmUp.status);
					expect({ valid: answer.valid, code: answer.code }).toEqual({
						valid: normal.valid,
						code: normal.code,
					});
				}
			}, 120_000);

			it("applies rate limits again once Redis returns, with no restart", async () => {
				await redis.start();
				await waitFor(
					() => client.status,
					(status) => status === "ready",
					{
						timeoutMs: 30_000,
						label: "the application's Redis client to reconnect",
					},
				);
				await delay(RATE_LIMIT_REDIS_RETRY_MS);

				const first = await validate();
				const second = await validate();
				expect(first.headers.get("x-ratelimit-limit")).toBe("1000");
				expect(second.headers.get("x-ratelimit-limit")).toBe("1000");
				expect(Number(second.headers.get("x-ratelimit-remaining"))).toBe(
					Number(first.headers.get("x-ratelimit-remaining")) - 1,
				);
			}, 120_000);
		});
	},
);
