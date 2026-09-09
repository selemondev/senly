/**
 * Integration tests for lost-callback recovery against a real PostgreSQL
 * database. Proves the status sweep converges a stuck intent idempotently via
 * compare-and-set, and never writes money state for a confirmed payment.
 *
 *   node --import tsx --test src/core/payments/status-sweeper.integration.test.ts
 *
 * Skips automatically when Docker is unavailable.
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import {
	Currency,
	PaymentIntentStatus,
	PaymentProviders,
	TransactionStatus,
} from "@senly/shared";

import type { PaymentProvider } from "@/core/payments/provider-registry";
import { sweepIntent } from "@/core/payments/status-sweeper";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

// A real M-Pesa CheckoutRequestID — contains underscores and must be stored and
// read back verbatim (regression guard for the id-prefix fix).
const CHECKOUT_REQUEST_ID = "ws_CO_191220191020363925";

const fakeProvider = (status: TransactionStatus | null): PaymentProvider => ({
	id: PaymentProviders.DARAJA,
	capabilities: () => [],
	supports: () => true,
	initiate: async () => {},
	queryStatus: async () => ({
		status,
		providerReference: CHECKOUT_REQUEST_ID,
		amount: null,
		raw: {},
	}),
});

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

		it("converges a stuck intent to FAILED via compare-and-set, idempotently", async () => {
			const intent = await seedProcessingIntent();

			const first = await sweepIntent(intent, {
				provider: fakeProvider(TransactionStatus.FAILED),
				internalAdapter: kit.internalAdapter,
			});
			assert.deepEqual(first, {
				polled: true,
				action: "mark_failed",
				transitioned: true,
			});

			const afterFirst = await kit.internalAdapter.findPaymentIntentById(
				intent.id,
			);
			assert.equal(afterFirst?.status, PaymentIntentStatus.FAILED);

			// Re-running must not re-transition a now-terminal intent (CAS no-op).
			const second = await sweepIntent(intent, {
				provider: fakeProvider(TransactionStatus.FAILED),
				internalAdapter: kit.internalAdapter,
			});
			assert.deepEqual(second, {
				polled: true,
				action: "mark_failed",
				transitioned: false,
			});
		});

		it("delegates a confirmed payment and does not mutate intent state", async () => {
			const intent = await seedProcessingIntent();
			let confirmedFor: string | null = null;

			const outcome = await sweepIntent(intent, {
				provider: fakeProvider(TransactionStatus.COMPLETED),
				internalAdapter: kit.internalAdapter,
				onConfirmed: async ({ intent: confirmed }) => {
					confirmedFor = confirmed.id;
				},
			});

			assert.deepEqual(outcome, {
				polled: true,
				action: "recover_success",
				transitioned: false,
			});
			assert.equal(confirmedFor, intent.id);

			// The sweep must not mark SUCCEEDED itself — application is delegated to the
			// idempotent callback path so the transaction/invoice writes happen there.
			const unchanged = await kit.internalAdapter.findPaymentIntentById(
				intent.id,
			);
			assert.equal(unchanged?.status, PaymentIntentStatus.PROCESSING);
		});

		it("does nothing for an indeterminate provider state", async () => {
			const intent = await seedProcessingIntent();
			const outcome = await sweepIntent(intent, {
				provider: fakeProvider(null),
				internalAdapter: kit.internalAdapter,
			});
			assert.deepEqual(outcome, {
				polled: true,
				action: "none",
				transitioned: false,
			});
			const unchanged = await kit.internalAdapter.findPaymentIntentById(
				intent.id,
			);
			assert.equal(unchanged?.status, PaymentIntentStatus.PROCESSING);
		});
	},
);
