import { paymentErrorFor, providerPaymentError } from "@senly/errors";
import { daraja } from "@senly/provider/daraja";
import { MPESA_ERROR_SOURCE } from "@senly/provider/daraja/errors";
import { PaymentIntentStatus } from "@senly/shared";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
	currentPromptRound,
	failPromptAttempt,
	markPromptAttemptOutcomeUnknown,
	openPromptRound,
	readAttemptRound,
	recordSentPrompt,
	releasePromptAttempt,
	settlePromptAttempt,
	promptSendPhase,
} from "@/core/payments/attempts/attempt-rounds";
import { servePaymentIntent } from "@/core/payments/attempts/served-intent";
import { captureProviders } from "@/core/providers/configured";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import { installCatalog } from "@/test-support/provider-scope";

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
		const paymentRegistry = createTestPaymentRegistry();
		let restore: () => void;

		beforeAll(async () => {
			restore = installCatalog(
				captureProviders({ providers: { daraja: daraja() }, mode: "test" }),
			);
			db = await startMigratedDatabase(engine, schemaWithout([]), {
				paymentRegistry: () => paymentRegistry,
				paymentErrorRegistry: () => paymentRegistry,
			});
		}, 300_000);

		afterAll(async () => {
			restore?.();
			paymentRegistry.shutdown();
			await db?.teardown();
		}, 60_000);

		const stores = () => ({
			adapter: db.adapter,
			internalAdapter: db.internal,
			paymentRegistry,
		});

		const phaseOf = async (id: string, key: string | undefined) =>
			promptSendPhase(await readAttemptRound(db.internal, id), key);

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
				metadata: JSON.stringify({
					_senly_phone_number: "254708374149",
					_senly_provider: "daraja",
				}),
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
			const intent = (await db.internal.findPaymentIntentById(id))!;
			await markPromptAttemptOutcomeUnknown(stores(), intent, key, {
				lastError: UNKNOWN,
			});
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

			const beforeRelease = (await db.internal.findPaymentIntentById(id))!;
			await releasePromptAttempt(stores(), beforeRelease, key, {
				lastError: refusal,
			});
			const released = (await db.internal.findPaymentIntentById(id))!;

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
						paymentRegistry,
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
				{ status: PaymentIntentStatus.FAILED },
			);
			await failPromptAttempt(stores(), failed!, "", { lastError: UNKNOWN });

			const settled = await db.internal.updatePaymentIntentStatusIfCurrent(
				id,
				[PaymentIntentStatus.FAILED],
				{
					status: PaymentIntentStatus.SUCCEEDED,
					completed_at: AT,
				},
			);
			await settlePromptAttempt(stores(), settled!, "ws_CO_late", {
				result: {
					merchant_request_id: "m_ws_CO_late",
					result_code: 0,
					result_desc: "Processed",
					provider_callback_id: "pcb_ws_CO_late",
				},
			});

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

		it("points latest_attempt_id to the earlier settled attempt when attempt 1 settles late after attempt 2 opened", async () => {
			const { id, key: firstKey } = await confirmedIntent();
			const firstIntent = (await db.internal.findPaymentIntentById(id))!;
			await recordSentPrompt(stores(), firstIntent, firstKey, {
				checkoutRequestId: "ws_CO_first",
				merchantRequestId: "m_ws_CO_first",
				phoneNumber: "254708374149",
				superseded: false,
			});
			const failed = await db.internal.updatePaymentIntentStatusIfCurrent(
				id,
				[PaymentIntentStatus.PROCESSING],
				{ status: PaymentIntentStatus.FAILED },
			);
			await failPromptAttempt(stores(), failed!, "ws_CO_first");

			const reopened = await db.internal.updatePaymentIntentStatusIfCurrent(
				id,
				[PaymentIntentStatus.FAILED],
				{ status: PaymentIntentStatus.PROCESSING },
			);
			const secondAttempt = await openPromptRound(stores(), reopened!, {
				dunningAttempt: null,
			});
			await recordSentPrompt(stores(), reopened!, secondAttempt.id, {
				checkoutRequestId: "ws_CO_second",
				merchantRequestId: "m_ws_CO_second",
				phoneNumber: "254708374149",
				superseded: false,
			});

			const settled = await db.internal.updatePaymentIntentStatusIfCurrent(
				id,
				[PaymentIntentStatus.PROCESSING],
				{ status: PaymentIntentStatus.SUCCEEDED, completed_at: AT },
			);
			await settlePromptAttempt(stores(), settled!, "ws_CO_first", {
				result: {
					merchant_request_id: "m_ws_CO_first",
					result_code: 0,
					result_desc: "Processed",
					provider_callback_id: "pcb_ws_CO_first",
					provider_receipt_number: "STKFIRST01",
				},
			});

			expect(await db.internal.findPaymentIntentLatestAttemptId(id)).toBe(
				firstKey,
			);
			const stored = await db.internal.findPaymentIntentById(id);
			const served = await servePaymentIntent(
				{
					internalAdapter: db.internal,
					paymentRegistry,
				},
				stored!,
			);
			expect(served.latest_attempt).toMatchObject({
				id: firstKey,
				status: "SUCCEEDED_LATE",
				payment_line: { text: "M-PESA STKFIRST01" },
			});
			expect(
				(await db.internal.listPaymentAttemptsForIntent(id)).map((row) => [
					row.id,
					row.status,
					row.provider_reference,
					row.raw,
				]),
			).toEqual([
				[
					firstKey,
					"SUCCEEDED_LATE",
					"ws_CO_first",
					expect.objectContaining({
						merchant_request_id: "m_ws_CO_first",
						provider_receipt_number: "STKFIRST01",
					}),
				],
				[
					secondAttempt.id,
					"SUPERSEDED",
					"ws_CO_second",
					expect.objectContaining({ merchant_request_id: "m_ws_CO_second" }),
				],
			]);
		});
	},
);
