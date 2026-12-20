import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { EventsEnum, WebHookStatus, WebHookTrigger } from "@senly/shared";
import {
	generateSigningKeyPair,
	importSigningKey,
	verifyWithOptions,
	verifyWebhookFromRequest,
	processWebhookOnce,
	signPayload,
} from "@senly/webhooks";
import { Redis } from "ioredis";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { createProviderCircuitBreakers } from "@/core/circuit-breaker";
import { stripPrefix } from "@/core/db/utils";
import { enqueueWebhookDelivery } from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import * as webhookRequest from "@/core/queue/workers/webhook-request";
import type { WorkerInstances } from "@/core/queue/workers/worker.config";
import { createWorkers } from "@/core/queue/workers/worker.config";
import { createRuntimeEvents } from "@/core/runtime/events";
import { webhookEndpointCreateRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { createTestDarajaAdapter } from "@/test-support/daraja";
import { withEndpointSecret } from "@/test-support/endpoint-secret";
import { INVOICE_PAID_DATA } from "@/test-support/event-data";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const skip = integrationUnavailableReason();
const HOUR_MS = 60 * 60_000;

describe.skipIf(skip !== null)(
	"webhook endpoint health (real BullMQ + Postgres)",
	() => {
		setDefaultTimeout(60_000);
		let database: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let workers: WorkerInstances;
		let prefix: string;
		let client: Redis;
		let publicKey: string;
		const inbox: { subject: string; text: string }[] = [];
		const messages: {
			headers: HeadersInit;
			body: string;
			timeoutMs?: number;
		}[] = [];
		const posts: string[] = [];
		let respond: () => Response = () => new Response("ok", { status: 200 });

		beforeAll(async () => {
			database = await createTestDatabase();
			redis = await createTestRedis();
			prefix = `test-webhook-health-${randomUUID().slice(0, 8)}`;
			queues = createQueues({
				connection: redis.connection,
				prefix,
				email: true,
			});
			client = new Redis({ host: redis.host, port: redis.port });
			const keys = await generateSigningKeyPair();
			publicKey = keys.publicKey;
			const ed25519 = await importSigningKey(keys.privateKey);
			workers = createWorkers({
				context: partialFake<PaymentContext>({
					options: {
						version: DEFAULT_VERSION,
						redis: ioRedisAdapter({ client }),
						webhooks: {
							timeoutMs: 20000,
							alertEmail: "ops@example.com",
							ed25519,
						},
					},
					version: DEFAULT_VERSION,
					adapter: database.adapter,
					internalAdapter: database.internalAdapter,
					runtimeEvents: createRuntimeEvents(),
					plugins: [],
					pluginEvents: {},
					logger: {
						info: () => {},
						warn: () => {},
						error: () => {},
						set: () => {},
						logWarning: () => {},
						flush: async () => {},
					},
				}),
				connection: redis.connection,
				prefix,
				adapter: database.adapter,
				internalAdapter: database.internalAdapter,
				darajaAdapter: createTestDarajaAdapter({}),
				breakers: createProviderCircuitBreakers(),
				queues,
				apiVersion: DEFAULT_VERSION,
				webhookSecret: "test_webhook_secret",
				emailAdapter: {
					async send(params) {
						expect(params.to).toBe("ops@example.com");
						inbox.push(params);
						return { provider: "local", accepted: ["ops@example.com"] };
					},
				},
			});
			await workers.webhook.waitUntilReady();
		}, 120_000);

		afterAll(async () => {
			await Promise.allSettled(
				Object.values(workers ?? {}).map((worker) => worker?.close()),
			);
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			client?.disconnect();
			await redis?.teardown();
			await database?.teardown();
		});

		beforeEach(async () => {
			await database.reset();
			posts.length = 0;
			messages.length = 0;
			respond = () => new Response("ok", { status: 200 });
			vi.spyOn(webhookRequest, "validateWebhookDestination").mockResolvedValue(
				undefined,
			);
			vi.spyOn(webhookRequest, "postWebhook").mockImplementation(
				async (url, init) => {
					messages.push(init);
					posts.push(url);
					return respond();
				},
			);
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		const seedEndpoint = async (
			state: {
				consecutive_failures?: number;
				failing_since?: Date;
				throttled_until?: Date;
			} = {},
		) => {
			const endpoint = await database.internalAdapter.createWebhookEndpoint(
				withEndpointSecret(
					webhookEndpointCreateRequestSchema.parse({
						url: `https://hooks.example.com/${randomUUID()}`,
						enabled_events: [EventsEnum.INVOICE_PAID],
						api_version: DEFAULT_VERSION,
					}),
				),
			);
			await database.pool.query(
				"update webhook_endpoints set consecutive_failures = $2, failing_since = $3, throttled_until = $4 where id = $1",
				[
					stripPrefix(endpoint.id),
					state.consecutive_failures ?? 0,
					state.failing_since ?? null,
					state.throttled_until ?? null,
				],
			);
			return endpoint;
		};

		const seedDelivery = async (endpoint: { id: string; url: string }) => {
			const event = await database.internalAdapter.createEvent({
				type: EventsEnum.INVOICE_PAID,
				data: INVOICE_PAID_DATA,
				object_type: "invoice",
				object_id: `in_${randomUUID()}`,
				api_version: DEFAULT_VERSION,
			});
			const delivery = await database.internalAdapter.createWebhookDelivery({
				endpoint_id: stripPrefix(endpoint.id),
				event_id: stripPrefix(event.id),
				url: endpoint.url,
				payload: { id: event.id, type: EventsEnum.INVOICE_PAID },
			});
			return {
				delivery,
				jobData: {
					delivery_id: delivery.id,
					endpoint_id: stripPrefix(delivery.endpoint_id),
				},
			};
		};

		const settled = async <T>(
			read: () => Promise<T>,
			done: (value: T) => boolean,
		) => {
			for (let poll = 0; poll < 120; poll++) {
				const value = await read();
				if (done(value)) return value;
				await delay(50);
			}
			throw new Error("State never settled");
		};

		const deliveryOf = (id: string) =>
			database.internalAdapter.findWebhookDeliveryById(stripPrefix(id));

		const endpointRow = async (id: string) =>
			(
				await database.pool.query<{
					is_active: boolean;
					disabled_reason: string | null;
					throttled_until: Date | null;
					consecutive_failures: number;
					failing_since: Date | null;
				}>(
					"select is_active, disabled_reason, throttled_until, consecutive_failures, failing_since from webhook_endpoints where id = $1",
					[stripPrefix(id)],
				)
			).rows[0]!;

		const disabledEvents = async () =>
			(
				await database.pool.query<{ data: { reason: string } }>(
					"select data from events where type = $1",
					[EventsEnum.WEBHOOK_ENDPOINT_DISABLED],
				)
			).rows;

		test("uses the configured timeout, signs v2a and emails the first failure once", async () => {
			const endpoint = await seedEndpoint();
			respond = () => new Response("down", { status: 500 });
			const alerts = () =>
				inbox.filter((item) => item.text.includes(endpoint.id));
			for (let n = 1; n <= 2; n++) {
				const { jobData } = await seedDelivery(endpoint);
				await enqueueWebhookDelivery(queues, jobData);
				await settled(
					() => endpointRow(endpoint.id),
					(row) => row.consecutive_failures === n,
				);
			}
			await settled(
				async () => alerts(),
				(items) => items.length > 0,
			);
			expect(alerts()).toHaveLength(1);
			expect(alerts()[0]?.text).toContain("HTTP 500");
			const sent = messages[0]!;
			expect(sent.timeoutMs).toBe(20000);
			const headers = Object.fromEntries(new Headers(sent.headers));
			expect(headers["webhook-signature"]).toMatch(/^v1,.* v2a,/);
			await expect(
				verifyWithOptions(sent.body, headers, {
					endpointId: endpoint.id,
					publicKeys: [publicKey],
				}),
			).resolves.toBeUndefined();
		});

		test("deduplicates verified deliveries across receivers and releases failed handlers", async () => {
			const secret = "whsec_" + btoa("a".repeat(32));
			const headers = await signPayload("whd_" + randomUUID(), "{}", secret);
			const result = await verifyWebhookFromRequest(
				new Request("https://example.com", {
					method: "POST",
					headers,
					body: "{}",
				}),
				{ secret },
			);
			if (!result.ok) throw result.error;
			const options = { scope: "billing", store: ioRedisAdapter({ client }) };
			await expect(
				processWebhookOnce(result, options, async () => {
					throw new Error("retry");
				}),
			).rejects.toThrow("retry");
			const start = Promise.withResolvers<void>();
			const finish = Promise.withResolvers<void>();
			const first = processWebhookOnce(result, options, async () => {
				start.resolve();
				await finish.promise;
			});
			await start.promise;
			const other = vi.fn(async () => {});
			const concurrent = await processWebhookOnce(
				result,
				{ ...options, store: ioRedisAdapter({ client }) },
				other,
			);
			finish.resolve();
			expect(await first).toBe("processed");
			expect(concurrent).toBe("busy");
			expect(await processWebhookOnce(result, options, other)).toBe(
				"duplicate",
			);
			expect(other).not.toHaveBeenCalled();
			expect(
				await processWebhookOnce(result, { ...options, scope: "other" }, other),
			).toBe("processed");
		});

		test("a failed test delivery stays out of the endpoint failure count and keeps trigger MANUAL", async () => {
			respond = () => new Response("nope", { status: 500 });
			const endpoint = await seedEndpoint();

			const delivery = await database.internalAdapter.createWebhookTestDelivery(
				endpoint,
				{ api_version: DEFAULT_VERSION },
			);
			await enqueueWebhookDelivery(queues, {
				delivery_id: delivery.id,
				endpoint_id: stripPrefix(delivery.endpoint_id),
			});
			const row = await settled(
				() => deliveryOf(delivery.id),
				(current) => current?.status === WebHookStatus.RETRYING,
			);

			const health = await endpointRow(endpoint.id);
			expect(row).toMatchObject({
				trigger: WebHookTrigger.MANUAL,
				attempts: 1,
			});
			expect(row?.payload).toMatchObject({
				type: EventsEnum.WEBHOOK_ENDPOINT_TEST,
			});
			expect(health.consecutive_failures).toBe(0);
			expect(health.failing_since).toBeNull();
			expect(health.is_active).toBe(true);
		});

		test("a 429 with Retry-After throttles the endpoint for that long and spends the delivery's attempt only once", async () => {
			respond = () =>
				new Response("slow down", {
					status: 429,
					headers: { "retry-after": "600" },
				});
			const endpoint = await seedEndpoint();
			const { delivery, jobData } = await seedDelivery(endpoint);
			const before = Date.now();

			await enqueueWebhookDelivery(queues, jobData);
			const row = await settled(
				() => deliveryOf(delivery.id),
				(current) => current?.status === WebHookStatus.RETRYING,
			);

			const health = await endpointRow(endpoint.id);
			expect(row).toMatchObject({ attempts: 1 });
			expect(row?.error).toContain("throttled until");
			expect(health.throttled_until!.getTime() - before).toBeGreaterThanOrEqual(
				599_000,
			);
			expect(health.throttled_until!.getTime() - before).toBeLessThan(610_000);
			expect(health.consecutive_failures).toBe(0);
			expect(health.failing_since).toBeNull();
			expect(health.is_active).toBe(true);
		});

		test("a 503 without Retry-After throttles the endpoint for 60 seconds", async () => {
			respond = () => new Response("down", { status: 503 });
			const endpoint = await seedEndpoint();
			const { delivery, jobData } = await seedDelivery(endpoint);
			const before = Date.now();

			await enqueueWebhookDelivery(queues, jobData);
			await settled(
				() => deliveryOf(delivery.id),
				(current) => current?.status === WebHookStatus.RETRYING,
			);

			const health = await endpointRow(endpoint.id);
			const throttleMs = health.throttled_until!.getTime() - before;
			expect(throttleMs).toBeGreaterThanOrEqual(59_000);
			expect(throttleMs).toBeLessThan(70_000);
		});

		test("a delivery for a throttled endpoint waits for the throttle to end without sending or spending an attempt", async () => {
			const until = new Date(Date.now() + 10 * 60_000);
			const endpoint = await seedEndpoint({ throttled_until: until });
			const { delivery, jobData } = await seedDelivery(endpoint);

			await enqueueWebhookDelivery(queues, jobData);
			const state = await settled(
				() => queues.webhook.getJobState(`wh-${delivery.id}`),
				(current) => current === "delayed",
			);

			const row = await deliveryOf(delivery.id);
			const job = await queues.webhook.getJob(`wh-${delivery.id}`);
			expect(state).toBe("delayed");
			expect(posts).toEqual([]);
			expect(row).toMatchObject({ status: WebHookStatus.PENDING, attempts: 0 });
			expect(row?.next_retry_at).toBe(Math.floor(until.getTime() / 1000));
			expect(job?.attemptsMade).toBe(0);
			expect(job!.delay).toBeGreaterThan(0);
		});

		test("a delivery whose job is older than 96 hours is sent although the endpoint is still throttled", async () => {
			const endpoint = await seedEndpoint({
				throttled_until: new Date(Date.now() + HOUR_MS),
			});
			const { delivery, jobData } = await seedDelivery(endpoint);
			const jobId = `wh-${delivery.id}`;
			await enqueueWebhookDelivery(queues, jobData, { delay: 60_000 });
			const redisClient = new Redis({
				host: redis.host,
				port: redis.port,
				maxRetriesPerRequest: null,
			});
			await redisClient.hset(
				queues.webhook.toKey(jobId),
				"timestamp",
				String(Date.now() - 97 * HOUR_MS),
			);
			await redisClient.quit();
			await (await queues.webhook.getJob(jobId))!.promote();

			const row = await settled(
				() => deliveryOf(delivery.id),
				(current) => current?.status === WebHookStatus.SUCCEEDED,
			);

			expect(posts).toEqual([endpoint.url]);
			expect(row?.attempts).toBe(1);
		});

		test("a 410 disables the endpoint, fails the delivery and emits one webhook_endpoint.disabled event", async () => {
			respond = () => new Response("gone", { status: 410 });
			const endpoint = await seedEndpoint();
			const first = await seedDelivery(endpoint);
			const second = await seedDelivery(endpoint);

			await Promise.all([
				enqueueWebhookDelivery(queues, first.jobData),
				enqueueWebhookDelivery(queues, second.jobData),
			]);
			await settled(
				async () => [
					await deliveryOf(first.delivery.id),
					await deliveryOf(second.delivery.id),
				],
				(rows) => rows.every((row) => row?.status === WebHookStatus.FAILED),
			);
			await settled(
				() => endpointRow(endpoint.id),
				(row) => !row.is_active,
			);
			await settled(disabledEvents, (rows) => rows.length >= 1);
			await delay(300);

			const health = await endpointRow(endpoint.id);
			const events = await disabledEvents();
			expect(health).toMatchObject({
				is_active: false,
				disabled_reason: "gone",
			});
			expect(events).toHaveLength(1);
			expect(events[0]!.data.reason).toBe("gone");
			const alerts = await settled(
				async () => inbox.filter((item) => item.text.includes(endpoint.id)),
				(items) => items.length > 0,
			);
			expect(alerts).toHaveLength(1);
			expect(alerts[0]?.text).toContain("disabled");
		});

		test("a delivery queued before the endpoint was disabled fails without being sent", async () => {
			respond = () => new Response("gone", { status: 410 });
			const endpoint = await seedEndpoint();
			const first = await seedDelivery(endpoint);
			await enqueueWebhookDelivery(queues, first.jobData);
			await settled(
				() => endpointRow(endpoint.id),
				(row) => !row.is_active,
			);
			posts.length = 0;
			const later = await seedDelivery(endpoint);

			await enqueueWebhookDelivery(queues, later.jobData);
			const row = await settled(
				() => deliveryOf(later.delivery.id),
				(current) => current?.status === WebHookStatus.FAILED,
			);

			expect(posts).toEqual([]);
			expect(row?.attempts).toBe(0);
			expect(await disabledEvents()).toHaveLength(1);
		});

		test("the tenth consecutive failure after 120 hours disables the endpoint", async () => {
			respond = () => new Response("boom", { status: 500 });
			const endpoint = await seedEndpoint({
				consecutive_failures: 9,
				failing_since: new Date(Date.now() - 121 * HOUR_MS),
			});
			const { delivery, jobData } = await seedDelivery(endpoint);

			await enqueueWebhookDelivery(queues, jobData);
			await settled(
				() => endpointRow(endpoint.id),
				(row) => !row.is_active,
			);

			const events = await disabledEvents();
			expect((await endpointRow(endpoint.id)).disabled_reason).toBe("failing");
			expect(events).toHaveLength(1);
			expect(events[0]!.data.reason).toBe("failing");
			expect((await deliveryOf(delivery.id))?.status).not.toBe(
				WebHookStatus.SUCCEEDED,
			);
		});

		test.each([
			["nine failures in total", 8, 121 * HOUR_MS],
			["ten failures inside 119 hours", 9, 119 * HOUR_MS],
		])("%s leave the endpoint active", async (_label, failures, age) => {
			respond = () => new Response("boom", { status: 500 });
			const endpoint = await seedEndpoint({
				consecutive_failures: failures,
				failing_since: new Date(Date.now() - age),
			});
			const { delivery, jobData } = await seedDelivery(endpoint);

			await enqueueWebhookDelivery(queues, jobData);
			await settled(
				() => deliveryOf(delivery.id),
				(row) => row?.status === WebHookStatus.RETRYING,
			);

			expect((await endpointRow(endpoint.id)).is_active).toBe(true);
			expect(await disabledEvents()).toEqual([]);
		});

		test("a successful delivery clears the failure streak", async () => {
			const endpoint = await seedEndpoint({
				consecutive_failures: 4,
				failing_since: new Date(Date.now() - 30 * HOUR_MS),
			});
			const { delivery, jobData } = await seedDelivery(endpoint);

			await enqueueWebhookDelivery(queues, jobData);
			await settled(
				() => deliveryOf(delivery.id),
				(row) => row?.status === WebHookStatus.SUCCEEDED,
			);

			await settled(
				() => endpointRow(endpoint.id),
				(row) => row.failing_since === null,
			);
			expect((await endpointRow(endpoint.id)).consecutive_failures).toBe(0);
		});
	},
);
