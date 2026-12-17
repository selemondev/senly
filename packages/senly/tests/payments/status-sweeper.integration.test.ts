import { Currency, PaymentIntentStatus } from "@senly/shared";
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

import { stripPrefix } from "@/core/db/utils";
import { handlePaymentStatusPoll } from "@/core/queue/workers/payments";
import type { InternalQueues } from "@/core/types/queues.interface";
import { createTestDarajaAdapter } from "@/test-support/daraja";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const paymentRegistry = createTestPaymentRegistry();

const skip = integrationUnavailableReason();

const CHECKOUT_REQUEST_ID = "ws_CO_191220191020363925";

describe.skipIf(skip !== null)(
	"status sweep — lost-callback recovery (real Postgres)",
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

		const seedProcessingIntent = async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `payer-${Date.now()}@example.com`,
				first_name: "Ada",
			});
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 1500,
				currency: Currency.KES,
				phone_number: "+254700000000",
				customer_id: customer.id,
				provider: "DARAJA",
			});
			const processing =
				await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
					intent.id,
					[PaymentIntentStatus.REQUIRES_CONFIRMATION],
					{
						status: PaymentIntentStatus.PROCESSING,
						provider_transaction_id: CHECKOUT_REQUEST_ID,
					},
				);
			expect(processing, "intent should move to PROCESSING").toBeTruthy();
			return processing!;
		};

		it("stores the external CheckoutRequestID verbatim (no prefix stripping)", async () => {
			const intent = await seedProcessingIntent();
			const attempt = (
				await kit.internalAdapter.findLatestPaymentAttempts([intent.id])
			).get(intent.id);
			expect(attempt?.provider_reference).toBe(CHECKOUT_REQUEST_ID);
		});
	},
);

describe.skipIf(skip !== null)(
	"status poll — candidate selection (real Postgres)",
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

		it("reaches a stale STK intent behind 100 older intents that have no CheckoutRequestID", async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: `poll-${Date.now()}@example.com`,
				first_name: "Wanjiru",
			});
			const createIntent = () =>
				kit.internalAdapter.createPaymentIntent({
					amount: 1_000,
					currency: Currency.KES,
					phone_number: "+254700000000",
					customer_id: customer.id,
					provider: "DARAJA",
				});
			for (let i = 0; i < 100; i += 1) await createIntent();
			await kit.pool.query(
				"update payment_intents set updated_at = now() - interval '2 hours'",
			);
			const stk = await createIntent();
			await kit.pool.query(
				"update payment_intents set status = 'PROCESSING' where id = $1",
				[stripPrefix(stk.id)],
			);
			await kit.internalAdapter.updatePaymentIntent(stk.id, {
				provider_transaction_id: "ws_CO_lost",
			});
			await kit.pool.query(
				`update payment_intents
				   set updated_at = now() - interval '10 minutes'
				 where id = $1`,
				[stripPrefix(stk.id)],
			);

			const queried: string[] = [];
			vi.spyOn(paymentRegistry, "adapter").mockReturnValue(
				createTestDarajaAdapter({
					stkQuery: async ({ checkout_request_id }) => {
						queried.push(checkout_request_id);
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

			const summary = await handlePaymentStatusPoll(
				kit.internalAdapter,
				partialFake<InternalQueues>({}),
				{
					paymentRegistry,
					staleBefore: new Date(Date.now() - 5 * 60_000),
					limit: 100,
					onError: () => {},
				},
			);

			expect({ summary, queried }).toEqual({
				summary: { candidates: 1, polled: 1, errored: 0 },
				queried: ["ws_CO_lost"],
			});
		});
	},
);
