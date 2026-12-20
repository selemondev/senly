import { setDefaultTimeout } from "bun:test";

import { QueueEvents } from "bullmq";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import type { ProviderCircuitBreakers } from "@/core/circuit-breaker";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import { paymentCapturedPosting } from "@/core/ledger/postings";
import { createQueues } from "@/core/queue/queues/queue.config";
import {
	registerScheduledJobs,
	removeScheduledJobs,
} from "@/core/queue/scheduler";
import type {
	WorkerDependencies,
	WorkerInstances,
} from "@/core/queue/workers/worker.config";
import { createWorkers } from "@/core/queue/workers/worker.config";
import type { PaymentContext } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { createTestDarajaAdapter } from "@/test-support/daraja";
import { KES_MPESA } from "@/test-support/ledger-network";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const skip = integrationUnavailableReason();

const LEDGER_CONSERVATION_JOB = { type: "ledger_conservation_check" as const };

describe.skipIf(skip !== null)(
	"ledger conservation scheduled job (real BullMQ + Postgres)",
	() => {
		setDefaultTimeout(60_000);
		let database: TestDatabase;
		let redis: TestRedis;
		let queues: ReturnType<typeof createQueues>;
		let workers: WorkerInstances;
		let paymentEvents: QueueEvents;

		beforeAll(async () => {
			database = await createTestDatabase();
			redis = await createTestRedis();
			const prefix = `test-ledger-${Math.trunc(process.hrtime()[1]).toString(36)}`;

			queues = createQueues({ connection: redis.connection, prefix });

			const dependencies: WorkerDependencies = {
				context: partialFake<PaymentContext>({
					options: partialFake<PaymentContext["options"]>({}),
				}),
				connection: redis.connection,
				prefix,
				adapter: database.adapter,
				internalAdapter: database.internalAdapter,
				darajaAdapter: createTestDarajaAdapter({}),
				breakers: partialFake<ProviderCircuitBreakers>({}),
				queues,
				apiVersion: DEFAULT_VERSION,
				webhookSecret: "test_webhook_secret",
			};

			workers = createWorkers(dependencies);
			paymentEvents = new QueueEvents(queues.payment.name, {
				connection: redis.connection,
			});
			await paymentEvents.waitUntilReady();
			await workers.payment.waitUntilReady();
		}, 120_000);

		afterAll(async () => {
			await paymentEvents?.close();
			const runningWorkers = [
				workers?.webhook,
				workers?.payment,
				workers?.invoice,
				workers?.subscription,
				workers?.email,
			].filter((worker): worker is NonNullable<typeof worker> =>
				Boolean(worker),
			);
			await Promise.allSettled(runningWorkers.map((worker) => worker.close()));
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await database?.teardown();
		});

		beforeEach(async () => {
			await database.reset();
		});

		const runConservationJob = async (): Promise<{ violations: number }> => {
			const job = await queues.payment.add(
				"check-ledger-conservation",
				LEDGER_CONSERVATION_JOB,
			);
			// SAFETY: ledger_conservation_check worker resolves to { violations: number }.
			return (await job.waitUntilFinished(paymentEvents)) as {
				violations: number;
			};
		};

		test("returns zero violations for a writer-built, balanced ledger", async () => {
			await postLedgerGroup(
				database.adapter,
				paymentCapturedPosting({
					...KES_MPESA,
					amount: 1500,
					sourceId: "pi_a",
				}),
			);
			await postLedgerGroup(
				database.adapter,
				paymentCapturedPosting({
					...KES_MPESA,
					amount: 4200,
					sourceId: "pi_b",
				}),
			);

			const result = await runConservationJob();
			expect(result.violations).toBe(0);
		});

		test("detects an unbalanced group injected past the writer's guard", async () => {
			await postLedgerGroup(
				database.adapter,
				paymentCapturedPosting({
					...KES_MPESA,
					amount: 1500,
					sourceId: "pi_ok",
				}),
			);
			await database.pool.query(
				`insert into ledger_entries
         (id, entry_group_id, account, direction, amount, currency, source_type, source_id, provider)
       values
         (gen_random_uuid(), '00000000-0000-4000-8000-0000000000aa', 'REVENUE',        'DEBIT',  1000, 'KES', 'manual', 'tamper', null),
         (gen_random_uuid(), '00000000-0000-4000-8000-0000000000aa', 'PROVIDER_CLEARING', 'CREDIT',  500, 'KES', 'manual', 'tamper', 'DARAJA')`,
			);

			const result = await runConservationJob();
			expect(
				result.violations,
				"the job must surface the injected imbalance",
			).toBeGreaterThanOrEqual(1);
		});

		test("registers a recurring scheduler entry for the conservation check", async () => {
			await registerScheduledJobs(queues);
			try {
				const schedulers = await queues.payment.getJobSchedulers();
				expect(
					schedulers.some(
						(scheduler) => scheduler.key === "ledger-conservation-check",
					),
					"ledger-conservation-check must be a registered payment-queue scheduler",
				).toBe(true);
			} finally {
				await removeScheduledJobs(queues);
			}
		});
	},
);
