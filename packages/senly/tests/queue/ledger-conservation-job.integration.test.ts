/**
 * End-to-end test for the `ledger_conservation_check` scheduled job — real Postgres,
 * real Redis, real BullMQ. Proves the full wiring: a job enqueued on the payment queue
 * is picked up by the real `createWorkers` payment worker, which runs the ledger
 * conservation reader and returns the violation count; and that `registerScheduledJobs`
 * actually registers the recurring scheduler entry.
 *
 *   node --import tsx --test src/core/queue/ledger-conservation-job.integration.test.ts
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { QueueEvents } from "bullmq";

import type { ProviderCircuitBreakers } from "@/core/circuit-breaker";
import { postLedgerGroup } from "@/core/ledger/ledger-writer";
import { paymentCapturedPosting } from "@/core/ledger/postings";
import type { DarajaClient } from "@/core/providers/daraja/types";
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
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const skip = integrationUnavailableReason();

const LEDGER_CONSERVATION_JOB = { type: "ledger_conservation_check" as const };

describe(
	"ledger conservation scheduled job (real BullMQ + Postgres)",
	{
		skip: skip ?? false,
	},
	() => {
		let database: TestDatabase;
		let redis: TestRedis;
		let queues: ReturnType<typeof createQueues>;
		let workers: WorkerInstances;
		let paymentEvents: QueueEvents;

		before(async () => {
			database = await createTestDatabase();
			redis = await createTestRedis();
			const prefix = `test-ledger-${Math.trunc(process.hrtime()[1]).toString(36)}`;

			queues = createQueues({ connection: redis.connection, prefix });

			const dependencies: WorkerDependencies = {
				context: {} as PaymentContext,
				connection: redis.connection,
				prefix,
				adapter: database.adapter,
				internalAdapter: database.internalAdapter,
				// Only the ledger-conservation branch runs in this suite; the Daraja/breaker
				// dependencies are captured but never invoked, so typed placeholders suffice.
				darajaClient: {} as DarajaClient,
				breakers: {} as ProviderCircuitBreakers,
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
		});

		after(async () => {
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
			return (await job.waitUntilFinished(paymentEvents)) as {
				violations: number;
			};
		};

		it("returns zero violations for a writer-built, balanced ledger", async () => {
			await postLedgerGroup(
				database.adapter,
				paymentCapturedPosting({ amount: 1500, sourceId: "pi_a" }),
			);
			await postLedgerGroup(
				database.adapter,
				paymentCapturedPosting({ amount: 4200, sourceId: "pi_b" }),
			);

			const result = await runConservationJob();
			assert.equal(result.violations, 0);
		});

		it("detects an unbalanced group injected past the writer's guard", async () => {
			await postLedgerGroup(
				database.adapter,
				paymentCapturedPosting({ amount: 1500, sourceId: "pi_ok" }),
			);
			await database.pool.query(
				`insert into ledger_entries
         (id, entry_group_id, account, direction, amount, currency, source_type, source_id)
       values
         (gen_random_uuid(), '00000000-0000-4000-8000-0000000000aa', 'REVENUE',        'DEBIT',  1000, 'KES', 'manual', 'tamper'),
         (gen_random_uuid(), '00000000-0000-4000-8000-0000000000aa', 'MPESA_CLEARING', 'CREDIT',  500, 'KES', 'manual', 'tamper')`,
			);

			const result = await runConservationJob();
			assert.ok(
				result.violations >= 1,
				"the job must surface the injected imbalance",
			);
		});

		it("registers a recurring scheduler entry for the conservation check", async () => {
			await registerScheduledJobs(queues);
			try {
				const schedulers = await queues.payment.getJobSchedulers();
				assert.ok(
					schedulers.some(
						(scheduler) => scheduler.key === "ledger-conservation-check",
					),
					"ledger-conservation-check must be a registered payment-queue scheduler",
				);
			} finally {
				await removeScheduledJobs(queues);
			}
		});
	},
);
