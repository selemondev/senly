import { Currency, PaymentIntentStatus, PaymentProviders } from "@senly/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

// A real M-Pesa CheckoutRequestID: its underscores must survive storage verbatim.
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
			// Move it to PROCESSING with a provider reference, as the initiation worker
			// does after STK push — verbatim external id (not prefix-stripped).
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
