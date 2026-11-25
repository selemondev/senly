import {
	MPESA_ERROR_SOURCE,
	paymentErrorFor,
	providerPaymentError,
} from "@senly/errors";
import { PaymentIntentStatus } from "@senly/shared";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
	currentPromptRound,
	failStkAttempt,
	markStkAttemptOutcomeUnknown,
	readAttemptRound,
	releaseStkAttempt,
	settleStkAttempt,
	stkSendPhase,
} from "@/core/payments/attempts/attempt-rounds";
import { servePaymentIntent } from "@/core/payments/attempts/served-intent";
import { stkResultMetadata } from "@/core/payments/provider-metadata";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

const AT = new Date("2026-11-20T09:00:00.000Z");

const UNKNOWN = paymentErrorFor(
	"provider_outcome_unknown",
	AT,
	MPESA_ERROR_SOURCE,
);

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

		const phaseOf = async (id: string, key: string | undefined) =>
			stkSendPhase(await readAttemptRound(db.internal, id), key);

		const confirmedIntent = async () => {
			const customerId = uuidv7();
			const intentId = uuidv7();
			await db.insert("customers", {
				id: customerId,
				first_name: "Amina",
				email: `${customerId}@example.com`,
			});
			await db.insert("payment_intents", {
				currency: "KES",
				id: intentId,
				customer_id: customerId,
				amount: 150_000,
				phone_number: "254708374149",
				payment_provider: "DARAJA",
			});
			const id = `pi_${intentId}`;
			await db.internal.confirmPaymentIntent(id);
			return {
				id,
				key: currentPromptRound(await readAttemptRound(db.internal, id)),
			};
		};

		const sendWithUnknownOutcome = async (
			id: string,
			key: string | undefined,
		) => {
			await db.internal.claimPaymentInitiationAttempt(id, key);
			const updated = await db.internal.updatePaymentIntent(id, {
				last_error: UNKNOWN,
			});
			await markStkAttemptOutcomeUnknown(stores(), updated, key);
		};

		it("commits a definitive refusal by failing the unknown attempt and starting a new one in the same round", async () => {
			const { id, key } = await confirmedIntent();
			await sendWithUnknownOutcome(id, key);
			const unknownPhase = await phaseOf(id, key);
			const refusal = providerPaymentError(
				"collect",
				"400.002.02",
				AT,
				MPESA_ERROR_SOURCE,
			).error;

			const released = await db.internal.updatePaymentIntent(id, {
				last_error: refusal,
			});
			await releaseStkAttempt(stores(), released, key);

			expect(released.status).toBe(PaymentIntentStatus.PROCESSING);
			expect({
				unknownPhase,
				releasedPhase: await phaseOf(id, key),
				attempts: (await db.internal.listPaymentAttemptsForIntent(id)).map(
					(row) => [row.status, row.last_error, row.raw, row.sent_at],
				),
			}).toEqual({
				unknownPhase: "outcome_unknown",
				releasedPhase: "not_sent",
				attempts: [
					["FAILED", UNKNOWN, {}, expect.any(Date)],
					["STARTED", refusal, { initiation_attempt: key }, null],
				],
			});
			expect(await db.internal.claimPaymentInitiationAttempt(id, key)).toEqual(
				expect.objectContaining({ claimed: true }),
			);
			const stored = await db.internal.findPaymentIntentById(id);
			expect(
				await servePaymentIntent(
					{
						internalAdapter: db.internal,
						paymentRegistry: createTestPaymentRegistry(),
					},
					stored!,
				),
			).toEqual(stored);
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
						merchant_request_id: "m_ws_CO_late",
						result_code: 0,
						result_desc: "Processed",
						provider_callback_id: "pcb_ws_CO_late",
					},
				],
			]);
			expect(await phaseOf(id, key)).toBe("prompt_stored");
		});
	},
);
