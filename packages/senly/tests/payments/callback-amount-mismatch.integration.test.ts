import { Currency, PaymentIntentStatus, PaymentProviders } from "@senly/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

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

describe.skipIf(skip !== null)(
	"STK callback amount mismatch is not settled (F2, real Postgres)",
	() => {
		let database: TestDatabase;
		const warnings: string[] = [];

		// The rejection path only reads the intent and logs a warning, so a capturing logger is enough.
		const context = {
			logger: {
				warn: (message: string) => warnings.push(message),
				info: () => {},
				error: () => {},
				debug: () => {},
			},
		} as unknown as PaymentContext;

		beforeAll(async () => {
			database = await createTestDatabase();
		}, 120_000);
		afterAll(async () => {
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
			expect(processing, "intent should move to PROCESSING").toBeTruthy();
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
			expect(after?.status, "intent must stay non-terminal").toBe(
				PaymentIntentStatus.PROCESSING,
			);
			expect(
				await rowCount("ledger_entries"),
				"no money may be posted on a mismatch",
			).toBe(0);
			expect(
				await rowCount("provider_event_records"),
				"no settlement event recorded",
			).toBe(0);
			expect(
				warnings.length,
				"the mismatch must be logged for review",
			).toBeGreaterThanOrEqual(1);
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
			expect(after?.status).toBe(PaymentIntentStatus.PROCESSING);
			expect(await rowCount("ledger_entries")).toBe(0);
		});
	},
);
