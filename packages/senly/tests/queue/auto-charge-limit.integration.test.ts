import { randomUUID } from "node:crypto";

import { CollectionMethod, Currency, Price, Product } from "@senly/shared";
import type { Job } from "bullmq";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type { ProviderCircuitBreakers } from "@/core/circuit-breaker";
import { stripPrefix } from "@/core/db/utils";
import type { DarajaClient } from "@/core/providers/daraja/types";
import { enqueueInvoiceAutoCharge } from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import type { WorkerInstances } from "@/core/queue/workers/worker.config";
import {
	createWorkers,
	shutdownWorkers,
} from "@/core/queue/workers/worker.config";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import { DEFAULT_DUNNING_CONFIG } from "@/core/subscriptions/retry-policy";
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

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"auto-charge above the M-PESA limit (real PostgreSQL + BullMQ)",
	{ timeout: 60_000 },
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let workers: WorkerInstances;
		const warnings: Array<{ message: string; detail: unknown }> = [];

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			const prefix = `test-ac-limit-${Math.trunc(process.hrtime()[1]).toString(36)}`;
			queues = createQueues({ connection: redis.connection, prefix });
			// SAFETY: the job stops before any Daraja call, so the client and breakers are never read.
			workers = createWorkers({
				context: {
					options: { version: DEFAULT_VERSION },
					dunning: DEFAULT_DUNNING_CONFIG,
					version: DEFAULT_VERSION,
					appName: "test",
					baseURL: "https://merchant.example.com",
					tunnelURL: "",
					adapter: kit.adapter,
					internalAdapter: kit.internalAdapter,
					internalQueues: queues,
					runtimeEvents: { emit: <T>(value: T) => value },
					plugins: [],
					pluginEvents: {},
					logger: {
						debug: () => {},
						info: () => {},
						warn: (message: string, detail: unknown) => {
							warnings.push({ message, detail });
						},
						error: () => {},
					},
				} as unknown as PaymentContext,
				connection: redis.connection,
				prefix,
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				darajaClient: {} as DarajaClient,
				breakers: {} as ProviderCircuitBreakers,
				queues,
				apiVersion: DEFAULT_VERSION,
				webhookSecret: "test_webhook_secret",
			});
			await workers.invoice?.waitUntilReady();
		}, 120_000);

		afterAll(async () => {
			if (workers) await shutdownWorkers(workers);
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await kit?.teardown();
		});

		const settle = async (job: Job | undefined): Promise<string> => {
			const worker = workers.invoice;
			if (!job || !worker) throw new Error("invoice job or worker missing");
			const { promise, resolve } = Promise.withResolvers<void>();
			const onSettled = (settled: Job | undefined) => {
				if (settled?.id === job.id) resolve();
			};
			worker.on("completed", onSettled);
			worker.on("failed", onSettled);
			try {
				const state = await job.getState();
				if (state === "waiting" || state === "active") await promise;
				return await job.getState();
			} finally {
				worker.off("completed", onSettled);
				worker.off("failed", onSettled);
			}
		};

		test("an open invoice of KES 250,000.01 records a failed payment, stops automatic collection and creates no payment", async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `ac-limit-${randomUUID()}@example.com`,
				first_name: "Wanjiru",
				phone_number: "+254712345678",
			});
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Fleet plan ${randomUUID()}`,
					type: Product.SERVICE,
				}),
			);
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 25_000_001,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
			const {
				rows: [invoice],
			} = await kit.pool.query<{ id: string }>(
				"select id from invoices where subscription_id = $1",
				[stripPrefix(subscription.id)],
			);
			await kit.internalAdapter.finalizeInvoice(invoice!.id);

			const job = await enqueueInvoiceAutoCharge(queues, {
				invoice_id: invoice!.id,
			});
			const state = await settle(job);
			const { rows: intents } = await kit.pool.query(
				"select id from payment_intents where invoice_id = $1",
				[invoice!.id],
			);
			const { rows: failures } = await kit.pool.query<{
				data: { error: { code: string } };
			}>(
				"select data from events where type = 'invoice.payment_failed' and object_id = $1",
				[stripPrefix(invoice!.id)],
			);
			const refused = await kit.internalAdapter.findInvoiceById(invoice!.id);

			expect(state).toBe("completed");
			expect(intents).toEqual([]);
			expect(failures.map((row) => row.data.error.code)).toEqual([
				"PAYMENT_AMOUNT_EXCEEDS_LIMIT",
			]);
			expect(refused?.status).toBe("OPEN");
			expect(refused?.auto_advance).toBe(false);
			expect(warnings).toContainEqual({
				message: "Auto-charge refused: invoice is above the M-PESA limit",
				detail: expect.objectContaining({
					code: "PAYMENT_AMOUNT_EXCEEDS_LIMIT",
					amount_due: 25_000_001,
				}),
			});
		});
	},
);
