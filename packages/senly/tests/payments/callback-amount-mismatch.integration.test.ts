/**
 * F2 end-to-end: a "success" STK callback whose reported amount does not match the
 * amount we requested must NOT settle. Drives the real `handlePaymentCallbackDurable`
 * against real Postgres and asserts the intent stays non-terminal with no ledger post
 * and no provider-event record.
 *
 *   node --import tsx --test src/core/payments/callback-amount-mismatch.integration.test.ts
 */

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { Currency, PaymentIntentStatus, PaymentProviders } from "@senly/shared";

import { handlePaymentCallbackDurable } from "@/core/queue/workers/worker";
import type { PaymentContext } from "@/core/types/context";
import type { PaymentCallbackJobData } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

describe(
	"STK callback amount mismatch is not settled (F2, real Postgres)",
	{
		skip: skip ?? false,
	},
	() => {
		let database: TestDatabase;
		const warnings: string[] = [];

		// Minimal context: the rejection path only reads the payment intent and logs a warning
		// before returning, so a capturing logger is all it needs.
		const context = {
			logger: {
				warn: (message: string) => warnings.push(message),
				info: () => {},
				error: () => {},
				debug: () => {},
			},
		} as unknown as PaymentContext;

		before(async () => {
			database = await createTestDatabase();
		});
		after(async () => {
			await database?.teardown();
		});
		beforeEach(async () => {
			warnings.length = 0;
			await database.reset();
		});

		const seedProcessingIntent = async (amount: number) => {
			const customer = await database.internalAdapter.createCustomer({
				email: `payer-${Date.now()}@example.com`,
				first_name: "Ada",
				last_name: "Lovelace",
				phone_number: "+254700000000",
			});
			const intent = await database.internalAdapter.createPaymentIntent({
				amount,
				currency: Currency.KES,
				phone_number: "+254700000000",
				customer_id: customer.id,
				provider: PaymentProviders.DARAJA,
			});
			const processing =
				await database.internalAdapter.updatePaymentIntentStatusIfCurrent(
					intent.id,
					[PaymentIntentStatus.REQUIRES_CONFIRMATION],
					{ status: PaymentIntentStatus.PROCESSING },
				);
			assert.ok(processing, "intent should move to PROCESSING");
			return intent;
		};

		const callbackFor = (
			intentId: string,
			reportedAmount: number,
		): PaymentCallbackJobData => ({
			provider: PaymentProviders.DARAJA,
			provider_account_id: "600000",
			payment_intent_id: intentId,
			provider_transaction_id: "ws_CO_mismatch",
			provider_event_id: "EVT_MISMATCH",
			provider_event_payload_hash: "hash_mismatch",
			result_code: 0,
			result_description: "The service request is processed successfully.",
			amount: reportedAmount,
			raw_callback: {},
		});

		const rowCount = async (table: string): Promise<number> => {
			const { rows } = await database.pool.query<{ count: string }>(
				`select count(*)::text as count from ${table}`,
			);
			return Number(rows[0]?.count ?? "0");
		};

		it("refuses to settle when the reported amount is less than requested", async () => {
			const intent = await seedProcessingIntent(1500);

			await handlePaymentCallbackDurable(
				callbackFor(intent.id, 50),
				context,
				database.internalAdapter,
				database.adapter,
				DEFAULT_VERSION,
			);

			const after = await database.internalAdapter.findPaymentIntentById(
				intent.id,
			);
			assert.equal(
				after?.status,
				PaymentIntentStatus.PROCESSING,
				"intent must stay non-terminal",
			);
			assert.equal(
				await rowCount("ledger_entries"),
				0,
				"no money may be posted on a mismatch",
			);
			assert.equal(
				await rowCount("provider_event_records"),
				0,
				"no settlement event recorded",
			);
			assert.ok(warnings.length >= 1, "the mismatch must be logged for review");
		});

		it("refuses to settle an overpayment as well", async () => {
			const intent = await seedProcessingIntent(1500);

			await handlePaymentCallbackDurable(
				callbackFor(intent.id, 1501),
				context,
				database.internalAdapter,
				database.adapter,
				DEFAULT_VERSION,
			);

			const after = await database.internalAdapter.findPaymentIntentById(
				intent.id,
			);
			assert.equal(after?.status, PaymentIntentStatus.PROCESSING);
			assert.equal(await rowCount("ledger_entries"), 0);
		});
	},
);
