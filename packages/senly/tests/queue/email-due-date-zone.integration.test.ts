import { setDefaultTimeout } from "bun:test";

import type { EmailAdapter, SendParams } from "@senly/email";
import { CollectionMethod } from "@senly/shared";
import type { Job } from "bullmq";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import type { ProviderCircuitBreakers } from "@/core/circuit-breaker";
import { enqueueEmail } from "@/core/queue/queues/jobs";
import { createQueues } from "@/core/queue/queues/queue.config";
import type { WorkerInstances } from "@/core/queue/workers/worker.config";
import {
	createWorkers,
	shutdownWorkers,
} from "@/core/queue/workers/worker.config";
import type { PaymentContext } from "@/core/types/context";
import type {
	EmailJobData,
	InternalQueues,
} from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { createTestDarajaAdapter } from "@/test-support/daraja";
import { partialFake } from "@/test-support/partial-fake";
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
const DUE_DATE = Date.parse("2027-03-31T21:30:00Z") / 1000;

describe.skipIf(unavailable !== null)(
	"invoice email due date in the billing zone (real BullMQ + PostgreSQL)",
	() => {
		setDefaultTimeout(60_000);
		let redis: TestRedis;
		let kit: TestDatabase;
		let queues: InternalQueues;
		let workers: WorkerInstances;
		const sent: Readonly<SendParams>[] = [];

		const emailAdapter: EmailAdapter = {
			send: async (params) => {
				sent.push(params);
				return { provider: "test", accepted: [String(params.to)] };
			},
		};

		const settle = async (job: Job | null) => {
			const worker = workers.email;
			if (!job || !worker) throw new Error("email job or worker missing");
			const { promise, resolve } = Promise.withResolvers<void>();
			const onSettled = (settled: Job | undefined) => {
				if (settled?.id === job.id) resolve();
			};
			worker.on("completed", onSettled);
			worker.on("failed", onSettled);
			try {
				const state = await job.getState();
				if (state === "waiting" || state === "active") await promise;
			} finally {
				worker.off("completed", onSettled);
				worker.off("failed", onSettled);
			}
		};

		beforeAll(async () => {
			redis = await createTestRedis();
			kit = await createTestDatabase();
			const prefix = `test-email-zone-${Math.trunc(process.hrtime()[1]).toString(36)}`;
			queues = createQueues({
				connection: redis.connection,
				prefix,
				email: true,
			});
			// SAFETY: only email jobs run, so the rest of the context and the other clients are never read.
			workers = createWorkers({
				context: partialFake<PaymentContext>({
					options: { redis: {} },
					logger: {
						info: () => {},
						warn: () => {},
						error: () => {},
					},
				}),
				connection: redis.connection,
				prefix,
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				darajaAdapter: createTestDarajaAdapter({}),
				breakers: {} as ProviderCircuitBreakers,
				queues,
				apiVersion: DEFAULT_VERSION,
				webhookSecret: "test_webhook_secret",
				emailAdapter,
			});
			await workers.email?.waitUntilReady();
		}, 120_000);

		afterAll(async () => {
			if (workers) await shutdownWorkers(workers);
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await kit?.teardown();
		});

		beforeEach(() => {
			sent.length = 0;
		});

		let seq = 0;
		const sendReminder = async (timeZone: string | undefined) => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `due-zone-${seq}-${crypto.randomUUID().slice(0, 8)}@example.com`,
				first_name: "Wanjiku",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
				...(timeZone && { time_zone: timeZone }),
			});
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			const job: EmailJobData = {
				type: "invoice.reminder",
				to: "wanjiku@example.com",
				customer_id: customer.id,
				data: {
					invoice_id: invoice.id,
					invoice_number: `INV-ZONE-${seq}`,
					amount_due: 10_000,
					amount_paid: 0,
					payment_link: "https://pay.example.com/inv",
					due_date: DUE_DATE,
					stage: "upcoming",
				},
			};
			await settle(await enqueueEmail(queues, job));
			expect(sent).toHaveLength(1);
			return sent[0]!;
		};

		test("shows the due date in Africa/Nairobi for a Nairobi customer: 1 April", async () => {
			const email = await sendReminder("Africa/Nairobi");

			expect(email.text).toContain("Due by 1 April 2027.");
			expect(email.html).toContain("Due by 1 April 2027.");
		});

		test("shows the due date on the previous day for a New York customer: 31 March", async () => {
			const email = await sendReminder("America/New_York");

			expect(email.text).toContain("Due by 31 March 2027.");
			expect(email.text).not.toContain("1 April");
		});

		test("shows the due date in Africa/Nairobi when the customer has no zone", async () => {
			const email = await sendReminder(undefined);

			expect(email.text).toContain("Due by 1 April 2027.");
		});
	},
);
