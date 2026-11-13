import { Currency, PaymentProviders } from "@senly/shared";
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

import { stripPrefix } from "@/core/db/utils";
import { handlePaymentStatusPoll } from "@/core/queue/workers/worker";
import type { InternalQueues } from "@/core/types/queues.interface";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const paymentRegistry = createTestPaymentRegistry();

describe.skipIf(integrationUnavailableReason() !== null)(
	"status poll with intents Daraja keeps reporting as pending (real Postgres)",
	{ timeout: 120_000 },
	() => {
		let kit: TestDatabase;

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		afterEach(() => {
			vi.restoreAllMocks();
		});

		test("a newer stale STK payment is polled even when 100 older ones keep answering pending", async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `poll-pending-${Date.now()}@example.com`,
				first_name: "Akinyi",
			});
			for (let i = 0; i < 101; i += 1) {
				const intent = await kit.internalAdapter.createPaymentIntent({
					amount: 1_000,
					currency: Currency.KES,
					phone_number: "+254700000000",
					customer_id: customer.id,
					provider: PaymentProviders.DARAJA,
				});
				const ageMinutes = i < 100 ? 120 - i : 10;
				await kit.pool.query(
					`update payment_intents
					   set status = 'PROCESSING',
					       provider_transaction_id = $2,
					       updated_at = now() - ($3 || ' minutes')::interval
					 where id = $1`,
					[
						stripPrefix(intent.id),
						i < 100 ? `ws_CO_pending_${i}` : "ws_CO_newer",
						String(ageMinutes),
					],
				);
			}

			const queried = new Set<string>();
			// SAFETY: the poll reads only queryStatus from the resolved provider.
			vi.spyOn(paymentRegistry, "resolve").mockReturnValue({
				...paymentRegistry.get("DARAJA"),
				queryStatus: async ({
					providerTransactionId,
				}: {
					providerTransactionId: string;
				}) => {
					queried.add(providerTransactionId);
					return {
						status: null,
						providerReference: providerTransactionId,
						amount: null,
						raw: { ResponseCode: "0", ResultCode: "4999" },
					};
				},
			} as never);

			const poll = () =>
				handlePaymentStatusPoll(
					kit.internalAdapter,
					// SAFETY: a pending answer enqueues nothing, so the queues are never read.
					{} as InternalQueues,
					{
						paymentRegistry,
						staleBefore: new Date(Date.now() - 5 * 60_000),
						limit: 100,
						onError: () => {},
					},
				);
			await poll();
			await poll();
			await poll();

			expect(queried.has("ws_CO_newer")).toBe(true);
		});
	},
);
