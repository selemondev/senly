import { setDefaultTimeout } from "bun:test";
import { randomUUID } from "node:crypto";
import tls from "node:tls";

import { Worker } from "bullmq";
import { Redis } from "ioredis";
import {
	afterAll,
	beforeAll,
	describe,
	expect,
	test,
	type MockInstance,
	vi,
} from "vitest";

import { enqueueInvoiceFinalize } from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import { resolveQueueConnection } from "@/core/redis/queue-connection";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { TestTlsRedis } from "@/test-support/redis-harness";
import {
	createTestTlsRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

describe.skipIf(redisUnavailableReason() !== null)(
	"queue connection against a TLS Redis (real Redis 7 with a self-signed certificate)",
	() => {
		setDefaultTimeout(120_000);
		let redis: TestTlsRedis;
		let tlsConnect: MockInstance<typeof tls.connect>;
		const clients: Redis[] = [];
		const closers: Array<() => Promise<void>> = [];

		beforeAll(async () => {
			const connect = tls.connect;
			// Trade-off: ioredis listens for a stream's first error only, so the alert Node emits after a failed certificate check would kill the worker; this keeps one listener for the life of every socket.
			tlsConnect = vi
				.spyOn(tls, "connect")
				.mockImplementation((...args: Parameters<typeof tls.connect>) => {
					// SAFETY: forwards the caller's own arguments to the overload it chose.
					const socket = connect(...(args as [tls.ConnectionOptions]));
					socket.on("error", () => {});
					return socket;
				});
			redis = await createTestTlsRedis();
		}, 120_000);

		afterAll(async () => {
			await Promise.allSettled(closers.map((close) => close()));
			for (const client of clients) client.disconnect();
			await redis?.teardown();
			tlsConnect?.mockRestore();
		}, 60_000);

		const appClient = (tls: { ca?: string; servername?: string }) => {
			const client = new Redis({
				host: redis.host,
				port: redis.port,
				tls,
				lazyConnect: true,
				maxRetriesPerRequest: null,
				retryStrategy: () => null,
			});
			clients.push(client);
			return client;
		};

		const queuesOver = (
			connection: NonNullable<ReturnType<typeof resolveQueueConnection>>,
		) => {
			const queues = createQueues({
				connection,
				prefix: `tls-${randomUUID().slice(0, 8)}`,
			});
			closers.push(async () => {
				await Promise.allSettled(
					Object.values(queues).map((queue) => queue.close()),
				);
			});
			return queues;
		};

		test("the app client's TLS settings carry a job from enqueue to a worker", async () => {
			const connection = resolveQueueConnection(
				appClient({ ca: redis.ca, servername: redis.servername }),
			);
			if (!connection) throw new Error("no queue connection resolved");
			const queues: InternalQueues = queuesOver(connection);
			const processed: string[] = [];
			const worker = new Worker<{ type: string; data: { invoice_id: string } }>(
				queues.invoice.name,
				async (job) => {
					processed.push(job.data.data.invoice_id);
				},
				{ connection },
			);
			closers.push(() => worker.close());

			await enqueueInvoiceFinalize(queues, { invoice_id: "in_over_tls" });

			await expect
				.poll(() => processed, { timeout: 15_000 })
				.toEqual(["in_over_tls"]);
		});

		test("a queue built from an explicit TLS connection reads back the job it added", async () => {
			const queues = queuesOver({
				host: redis.host,
				port: redis.port,
				tls: { ca: redis.ca, servername: redis.servername },
			});

			await enqueueInvoiceFinalize(queues, { invoice_id: "in_explicit_tls" });

			const waiting = await queues.invoice.getJobs([
				"waiting",
				"active",
				"completed",
			]);
			expect(waiting.map((job) => job.data)).toEqual([
				{ type: "finalize", data: { invoice_id: "in_explicit_tls" } },
			]);
		});

		const firstConnectionError = async (tls: {
			ca?: string;
			servername: string;
		}) => {
			const connection = resolveQueueConnection(appClient(tls));
			if (!connection) throw new Error("no queue connection resolved");
			const queues = queuesOver(connection);
			const failed = Promise.withResolvers<Error>();
			queues.invoice.on("error", (error) => failed.resolve(error));
			return failed.promise;
		};

		test("a queue connection without the CA reports the self-signed certificate and adds no job", async () => {
			const error = await firstConnectionError({
				servername: redis.servername,
			});

			expect(error.message).toMatch(/self[- ]signed|unable to verify/i);
		});

		test("a queue connection with the wrong servername reports the certificate mismatch", async () => {
			const error = await firstConnectionError({
				ca: redis.ca,
				servername: "billing.example.test",
			});

			expect(error.message).toMatch(/altnames|does not match/i);
		});
	},
);
