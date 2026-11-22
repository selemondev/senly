import { createPaymentError, paymentErrorFor } from "@senly/errors";
import { PaymentIntentStatus, PaymentProviders } from "@senly/shared";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
	initiationAttempt,
	providerMetadataRecord,
} from "@/core/payments/initiation-attempt";
import { stkResultMetadata } from "@/core/payments/provider-metadata";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

const AT = new Date("2026-11-20T09:00:00.000Z");

describe
	.skipIf(integrationUnavailableReason() !== null)
	.each(["postgres:16", "mysql:8.4"] as const)(
	"an old prompt's success routed to another intent on %s",
	(engine) => {
		let db: MigratedDatabase;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout([]));
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		const createIntent = async () => {
			const customerId = uuidv7();
			const intentId = uuidv7();
			await db.insert("customers", {
				id: customerId,
				first_name: "Amina",
				email: `${customerId}@example.com`,
			});
			await db.insert("payment_intents", {
				id: intentId,
				customer_id: customerId,
				amount: 150_000,
				phone_number: "254708374149",
				payment_provider: "DARAJA",
			});
			return `pi_${intentId}`;
		};

		const storePrompt = (id: string, checkoutRequestId: string) =>
			db.internal.updatePaymentIntentUnderLock(id, (current) => ({
				provider_transaction_id: checkoutRequestId,
				provider_metadata: {
					...providerMetadataRecord(current),
					merchant_request_id: `m_${checkoutRequestId}`,
					checkout_request_id: checkoutRequestId,
					prompt_attempt: initiationAttempt(current) ?? null,
					prompt_sent_at: AT.toISOString(),
				},
			}));

		const result = (checkoutRequestId: string, resultCode: number) => ({
			provider_transaction_id: checkoutRequestId,
			result_code: resultCode,
			result_description: resultCode === 0 ? "Processed" : "Cancelled",
			provider_callback_id: `pcb_${checkoutRequestId}`,
		});

		it("settles the intent it was routed to and leaves the reference on the old attempt", async () => {
			const x = await createIntent();
			await db.internal.confirmPaymentIntent(x);
			await storePrompt(x, "ws_CO_old_x");
			await db.internal.updatePaymentIntentStatusIfCurrent(
				x,
				[PaymentIntentStatus.PROCESSING],
				{
					status: PaymentIntentStatus.FAILED,
					provider_metadata: stkResultMetadata(
						result("ws_CO_old_x", 1032),
						"m_ws_CO_old_x",
					),
					last_error: createPaymentError(PaymentProviders.DARAJA, "1032", AT),
				},
			);
			await db.internal.confirmPaymentIntent(x);
			await storePrompt(x, "ws_CO_new_x");
			const y = await createIntent();
			await db.internal.confirmPaymentIntent(y);

			const settled = await db.internal.updatePaymentIntentStatusIfCurrent(
				y,
				[PaymentIntentStatus.PROCESSING],
				{
					status: PaymentIntentStatus.SUCCEEDED,
					provider_transaction_id: "ws_CO_old_x",
					provider_metadata: stkResultMetadata(
						result("ws_CO_old_x", 0),
						"m_ws_CO_old_x",
					),
					completed_at: AT,
				},
			);
			await db.internal.updatePaymentIntent(y, {
				last_error: paymentErrorFor(
					"provider_outcome_unknown",
					AT,
					null,
					PaymentProviders.DARAJA,
				),
			});

			expect(settled?.status).toBe(PaymentIntentStatus.SUCCEEDED);
			expect(
				(await db.internal.listPaymentAttemptsForIntent(y)).map((row) => [
					row.status,
					row.provider_reference,
					row.raw,
				]),
			).toEqual([
				[
					"SUCCEEDED",
					null,
					expect.objectContaining({ held_provider_reference: "ws_CO_old_x" }),
				],
			]);
			expect(
				(await db.internal.listPaymentAttemptsForIntent(x)).map((row) => [
					row.status,
					row.provider_reference,
				]),
			).toEqual([
				["FAILED", "ws_CO_old_x"],
				["PENDING", "ws_CO_new_x"],
			]);
		});
	},
);
