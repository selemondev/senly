import { Currency, PaymentIntentStatus, PaymentProviders } from "@senly/shared";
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
import { DARAJA_PROVIDER_ID } from "@/core/providers/daraja";
import { handlePaymentStatusPoll } from "@/core/queue/workers/worker";
import type { InternalQueues } from "@/core/types/queues.interface";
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
				provider: PaymentProviders.DARAJA,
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
			expect(intent.provider_transaction_id).toBe(CHECKOUT_REQUEST_ID);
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
					provider: PaymentProviders.DARAJA,
				});
			for (let i = 0; i < 100; i += 1) await createIntent();
			await kit.pool.query(
				"update payment_intents set updated_at = now() - interval '2 hours'",
			);
			const stk = await createIntent();
			await kit.pool.query(
				`update payment_intents
				   set status = 'PROCESSING', provider_transaction_id = 'ws_CO_lost',
				       updated_at = now() - interval '10 minutes'
				 where id = $1`,
				[stripPrefix(stk.id)],
			);

			const queried: string[] = [];
			// SAFETY: the poll reads only id and gaps.unreceiptedQuery from the M-PESA adapter.
			vi.spyOn(paymentRegistry, "adapter").mockReturnValue({
				id: DARAJA_PROVIDER_ID,
				gaps: {
					unreceiptedQuery: async (reference: string) => {
						queried.push(reference);
						return {};
					},
				},
			} as never);

			const summary = await handlePaymentStatusPoll(
				kit.internalAdapter,
				{} as InternalQueues,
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
