import { Currency, PaymentIntentStatus, PaymentProviders } from "@senly/shared";
import { Worker } from "bullmq";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { initiateProviderPayment } from "@/core/payments/initiate-provider-payment";
import { createQueues } from "@/core/queue/queues/queue.config";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import { createTestRedis } from "@/test-support/redis-harness";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"STK initiation attempts (real PostgreSQL + Redis)",
	{ timeout: 60_000 },
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;

		beforeAll(async () => {
			kit = await createTestDatabase();
			redis = await createTestRedis();
			queues = createQueues({
				connection: redis.connection,
				prefix: `test-pay-attempts-${Math.trunc(process.hrtime()[1]).toString(36)}`,
			});
		}, 120_000);

		afterAll(async () => {
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await redis?.teardown();
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
			await Promise.all(
				Object.values(queues).map((queue) => queue.obliterate({ force: true })),
			);
		});

		const seedIntent = async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `attempts-${Date.now()}@example.com`,
				first_name: "Wanjiru",
			});
			return kit.internalAdapter.createPaymentIntent({
				amount: 1_000,
				currency: Currency.KES,
				phone_number: "+254711111111",
				customer_id: customer.id,
				provider: PaymentProviders.DARAJA,
			});
		};

		const confirmAndInitiate = async (intentId: string) => {
			const confirmed =
				await kit.internalAdapter.confirmPaymentIntent(intentId);
			expect(confirmed?.status).toBe(PaymentIntentStatus.PROCESSING);
			await initiateProviderPayment(queues, confirmed!);
			return confirmed!;
		};

		const pendingInitiations = async () =>
			(
				await queues.payment.getJobs([
					"waiting",
					"delayed",
					"prioritized",
					"active",
				])
			).filter((job) => job?.data.type === "payment_initiation");

		test("re-confirming after the first initiation job finished queues a new STK push", async () => {
			const intent = await seedIntent();
			const processed: string[] = [];
			const worker = new Worker(
				queues.payment.name,
				async (job) => {
					processed.push(job.data.data.phone_number);
				},
				{ connection: redis.connection },
			);
			try {
				await confirmAndInitiate(intent.id);
				await vi.waitFor(() => expect(processed).toHaveLength(1), {
					timeout: 10_000,
				});

				await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
					intent.id,
					[PaymentIntentStatus.PROCESSING],
					{
						status: PaymentIntentStatus.FAILED,
						provider_transaction_id: "ws_CO_first",
						provider_metadata: { checkout_request_id: "ws_CO_first" },
					},
				);
				await kit.internalAdapter.updatePaymentIntent(intent.id, {
					phone_number: "+254722222222",
				});
				await confirmAndInitiate(intent.id);
				await vi.waitFor(() => expect(processed).toHaveLength(2), {
					timeout: 10_000,
				});
			} finally {
				await worker.close();
			}

			expect(processed).toEqual(["+254711111111", "+254722222222"]);
		});

		test("enqueueing one confirm attempt twice queues one STK push", async () => {
			const intent = await seedIntent();
			const confirmed = await confirmAndInitiate(intent.id);
			await initiateProviderPayment(queues, confirmed);

			expect(await pendingInitiations()).toHaveLength(1);
		});
	},
);
