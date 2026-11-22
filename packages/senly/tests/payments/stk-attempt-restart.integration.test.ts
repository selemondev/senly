import { createPaymentError, paymentErrorFor } from "@senly/errors";
import { PaymentIntentStatus, PaymentProviders } from "@senly/shared";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { servePaymentIntent } from "@/core/payments/attempts/served-intent";
import {
	failStkAttempt,
	markStkAttemptOutcomeUnknown,
	releaseStkAttempt,
	settleStkAttempt,
} from "@/core/payments/attempts/stk-attempts";
import {
	changeStkAttempt,
	initiationAttempt,
	providerMetadataRecord,
} from "@/core/payments/initiation-attempt";
import { stkResultMetadata } from "@/core/payments/provider-metadata";
import { outcomeUnknownMetadata } from "@/core/providers/daraja/initiation-outcome";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

const AT = new Date("2026-11-20T09:00:00.000Z");

const UNKNOWN = paymentErrorFor(
	"provider_outcome_unknown",
	AT,
	null,
	PaymentProviders.DARAJA,
);

const SENT = ["sent_without_prompt", "outcome_unknown"] as const;

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"a Daraja send after an unknown outcome on %s",
	(engine) => {
		let db: MigratedDatabase;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout([]));
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		const stores = () => ({
			adapter: db.adapter,
			internalAdapter: db.internal,
		});

		const confirmedIntent = async () => {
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
			const id = `pi_${intentId}`;
			const confirmed = await db.internal.confirmPaymentIntent(id);
			return { id, key: initiationAttempt(confirmed!) };
		};

		const sendWithUnknownOutcome = async (
			id: string,
			key: string | undefined,
		) => {
			await db.internal.claimPaymentInitiationAttempt(id, key);
			return await db.internal.updatePaymentIntentUnderLock(
				id,
				changeStkAttempt(key, SENT, (current) => ({
					provider_metadata: {
						...providerMetadataRecord(current),
						...outcomeUnknownMetadata,
					},
					last_error: UNKNOWN,
				})),
				(updated) => markStkAttemptOutcomeUnknown(stores(), updated, key),
			);
		};

		it("commits a definitive refusal by failing the unknown attempt and starting a new one", async () => {
			const { id, key } = await confirmedIntent();
			await sendWithUnknownOutcome(id, key);
			const refusal = createPaymentError(
				PaymentProviders.DARAJA,
				"400.002.02",
				AT,
			);

			const released = await db.internal.updatePaymentIntentUnderLock(
				id,
				changeStkAttempt(key, SENT, (current) => ({
					last_error: refusal,
					provider_metadata: Object.fromEntries(
						Object.entries(providerMetadataRecord(current)).filter(
							([field]) =>
								field !== "initiation_sent_attempt" &&
								field !== "initiation_sent_at",
						),
					),
				})),
				(updated) => releaseStkAttempt(stores(), updated, key),
			);

			expect(released?.status).toBe(PaymentIntentStatus.PROCESSING);
			expect(
				(await db.internal.listPaymentAttemptsForIntent(id)).map((row) => [
					row.status,
					row.last_error,
					row.raw,
					row.sent_at,
				]),
			).toEqual([
				["FAILED", UNKNOWN, { initiation_attempt: key }, expect.any(Date)],
				["STARTED", refusal, { initiation_attempt: key }, null],
			]);
			const stored = await db.internal.findPaymentIntentById(id);
			expect(await servePaymentIntent(db.internal, stored!)).toEqual(stored);
		});

		it("settles the failed attempt late when a success arrives for a prompt it never recorded", async () => {
			const { id, key } = await confirmedIntent();
			await sendWithUnknownOutcome(id, key);
			const failed = await db.internal.updatePaymentIntentStatusIfCurrent(
				id,
				[PaymentIntentStatus.PROCESSING],
				{ status: PaymentIntentStatus.FAILED, last_error: UNKNOWN },
			);
			await failStkAttempt(stores(), failed!, "");

			const settled = await db.internal.updatePaymentIntentStatusIfCurrent(
				id,
				[PaymentIntentStatus.FAILED],
				{
					status: PaymentIntentStatus.SUCCEEDED,
					provider_transaction_id: "ws_CO_late",
					provider_metadata: stkResultMetadata(
						{
							provider_transaction_id: "ws_CO_late",
							result_code: 0,
							result_description: "Processed",
							provider_callback_id: "pcb_ws_CO_late",
						},
						"m_ws_CO_late",
					),
					completed_at: AT,
				},
			);
			await settleStkAttempt(stores(), settled!, "ws_CO_late");

			expect(settled?.status).toBe(PaymentIntentStatus.SUCCEEDED);
			expect(
				(await db.internal.listPaymentAttemptsForIntent(id)).map((row) => [
					row.status,
					row.provider_reference,
					row.raw,
				]),
			).toEqual([
				[
					"SUCCEEDED_LATE",
					"ws_CO_late",
					{
						initiation_attempt: key,
						merchant_request_id: "m_ws_CO_late",
						result_code: 0,
						result_desc: "Processed",
						provider_callback_id: "pcb_ws_CO_late",
					},
				],
			]);
		});
	},
);
