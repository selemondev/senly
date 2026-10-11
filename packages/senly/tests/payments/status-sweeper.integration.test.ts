import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { Currency, PaymentIntentStatus, PaymentProviders } from "@senly/shared";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

// A real M-Pesa CheckoutRequestID: its underscores must survive storage verbatim.
const CHECKOUT_REQUEST_ID = "ws_CO_191220191020363925";

describe(
	"status sweep — lost-callback recovery (real Postgres)",
	{
		skip: skip ?? false,
	},
	() => {
		let kit: TestDatabase;

		before(async () => {
			kit = await createTestDatabase();
		});

		after(async () => {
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
			assert.ok(processing, "intent should move to PROCESSING");
			return processing;
		};

		it("stores the external CheckoutRequestID verbatim (no prefix stripping)", async () => {
			const intent = await seedProcessingIntent();
			assert.equal(intent.provider_transaction_id, CHECKOUT_REQUEST_ID);
		});
	},
);
