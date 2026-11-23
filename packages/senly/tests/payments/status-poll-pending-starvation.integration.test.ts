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
	setDefaultTimeout,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { handlePaymentStatusPoll } from "@/core/queue/workers/worker";
import type { InternalQueues } from "@/core/types/queues.interface";
import { createTestDarajaAdapter } from "@/test-support/daraja";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import {
	seedStkPrompt,
	seedStkRound,
} from "@/test-support/stk-prompt-attempts";

const paymentRegistry = createTestPaymentRegistry();

describe.skipIf(integrationUnavailableReason() !== null)(
	"status poll with intents Daraja keeps reporting as pending (real Postgres)",
	() => {
		setDefaultTimeout(120_000);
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
				const id = stripPrefix(intent.id);
				const reference = i < 100 ? `ws_CO_pending_${i}` : "ws_CO_newer";
				await seedStkPrompt(kit, id, reference, {
					key: await seedStkRound(kit, id),
				});
				const ageMinutes = i < 100 ? 120 - i : 10;
				await kit.pool.query(
					`update payment_intents
					   set status = 'PROCESSING',
					       provider_transaction_id = $2,
					       updated_at = now() - ($3 || ' minutes')::interval
					 where id = $1`,
					[id, reference, String(ageMinutes)],
				);
			}

			const queried = new Set<string>();
			vi.spyOn(paymentRegistry, "adapter").mockReturnValue(
				createTestDarajaAdapter({
					stkQuery: async ({ checkout_request_id }) => {
						queried.add(checkout_request_id);
						return {
							ResponseCode: "0",
							ResponseDescription: "Accepted",
							MerchantRequestID: `mr_${checkout_request_id}`,
							CheckoutRequestID: checkout_request_id,
							ResultCode: "4999",
							ResultDesc: "The transaction is still under processing",
						};
					},
				}),
			);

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

		test("a sweep page reads its latest attempts without reading the same payments again", async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `poll-page-${Date.now()}@example.com`,
				first_name: "Akinyi",
			});
			const ids: string[] = [];
			for (let i = 0; i < 3; i += 1) {
				const intent = await kit.internalAdapter.createPaymentIntent({
					amount: 1_000,
					currency: Currency.KES,
					phone_number: "+254700000000",
					customer_id: customer.id,
					provider: PaymentProviders.DARAJA,
				});
				const id = stripPrefix(intent.id);
				ids.push(id);
				await seedStkPrompt(kit, id, `ws_CO_page_${i}`, {
					key: await seedStkRound(kit, id),
				});
				await kit.pool.query(
					`update payment_intents
					   set status = 'PROCESSING',
					       provider_transaction_id = $2,
					       updated_at = now() - ($3 || ' minutes')::interval
					 where id = $1`,
					[id, `ws_CO_page_${i}`, String(30 - i)],
				);
			}

			const sent = vi.spyOn(kit.pool, "query");
			const stale = await kit.internalAdapter.findStalePaymentIntents(
				new Date(Date.now() - 5 * 60_000),
				100,
			);

			expect(stale.map((intent) => stripPrefix(intent.id))).toEqual(ids);
			expect(
				sent.mock.calls
					.map((call) => JSON.stringify(call))
					.filter((text) => ids.some((id) => text.includes(id))),
			).toEqual([]);
		});
	},
);
