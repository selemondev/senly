import { PaymentIntentStatus } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	setDefaultTimeout,
	test,
	vi,
} from "vitest";

import {
	awaitsUnrecordedStkPrompt,
	earlierCheckoutRequestIds,
	initiationAttempt,
	promptPhoneNumbers,
	providerMetadataRecord,
	stkAttemptPhase,
} from "@/core/payments/initiation-attempt";
import { isInitiationOutcomeUnknown } from "@/core/providers/daraja/initiation-outcome";
import type { PaymentCallbackJobData } from "@/core/types/queues.interface";
import { MIGRATED_ENGINES } from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import type { StkHarness } from "./stk-harness";
import {
	AMOUNT,
	SHORT_CODE,
	acceptedPush,
	startStkHarness,
	stkCallbackBody,
} from "./stk-harness";

const PHONE = "+254708374149";
const NEW_PHONE = "+254711000111";

const FROZEN_WRITABLE = ["provider_metadata", "last_error", "updated_at"];

const withoutWritable = (row: Record<string, unknown>) =>
	Object.fromEntries(
		Object.entries(row).filter(([column]) => !FROZEN_WRITABLE.includes(column)),
	);

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"Daraja payments write payment attempt rows beside the intent's provider_metadata on %s",
	(engine) => {
		setDefaultTimeout(60_000);
		let h: StkHarness;

		beforeAll(async () => {
			h = await startStkHarness(engine, "attempt-rows");
		}, 300_000);

		afterAll(async () => {
			await h?.teardown();
		}, 60_000);

		beforeEach(async () => {
			await h.reset();
		});

		const promptedIntent = async (checkoutRequestId: string) => {
			const id = await h.createIntent(PHONE);
			await h.confirm(id);
			h.pushPlans.push({ kind: "accept", checkoutRequestId });
			await h.runInitiations();
			return id;
		};

		const failedIntent = async (checkoutRequestId: string) => {
			const id = await promptedIntent(checkoutRequestId);
			h.queryResults.set(checkoutRequestId, "1032");
			await h.deliverStkCallback(
				stkCallbackBody(checkoutRequestId, 1032, PHONE),
			);
			return id;
		};

		test("an STK attempt row expires 5 minutes and stops being watched 24 hours after its creation", async () => {
			const id = await promptedIntent("ws_CO_WINDOW_1");
			const [row] = await h.attemptsOf(id);

			expect({
				expiresAfterMs:
					(row?.expires_at?.getTime() ?? 0) - (row?.created_at.getTime() ?? 0),
				watchAfterMs:
					(row?.watch_until?.getTime() ?? 0) - (row?.created_at.getTime() ?? 0),
			}).toEqual({ expiresAfterMs: 300_000, watchAfterMs: 86_400_000 });
		});

		test("each STK confirm writes one attempt row whose initiation key and prompt match provider_metadata", async () => {
			const id = await h.createIntent(PHONE);

			await h.confirm(id);
			await expect(h.confirm(id)).rejects.toMatchObject({
				cause: { errorCode: "PAYMENT_INTENT_ALREADY_PROCESSING" },
			});
			const confirmed = await h.intentOf(id);
			const afterConfirm = await h.attemptsOf(id);

			h.pushPlans.push({ kind: "accept", checkoutRequestId: "ws_CO_ROW_1" });
			await h.runInitiations();
			const prompted = await h.intentOf(id);
			const promptedMetadata = providerMetadataRecord(prompted);

			h.queryResults.set("ws_CO_ROW_1", "1032");
			await h.deliverStkCallback(stkCallbackBody("ws_CO_ROW_1", 1032, PHONE));
			await h.patch(id, { phone_number: NEW_PHONE });
			await h.confirm(id);
			const retried = await h.intentOf(id);
			const rows = await h.attemptsOf(id);

			expect({
				confirmStatus: confirmed.status,
				afterConfirm: afterConfirm.map((row) => ({
					status: row.status,
					raw: row.raw,
					provider: row.provider,
					network: row.network,
					account: row.account,
					flow: row.flow,
					payer_identifier: row.payer_identifier,
					amount: row.amount,
				})),
				promptedMetadata: {
					checkout_request_id: promptedMetadata.checkout_request_id,
					prompt_attempt: promptedMetadata.prompt_attempt,
					initiation_sent_attempt: promptedMetadata.initiation_sent_attempt,
					prompt_phone_numbers: promptedMetadata.prompt_phone_numbers,
				},
				promptedTransaction: prompted.provider_transaction_id,
				rows: rows.map((row) => ({
					status: row.status,
					raw: row.raw,
					provider_reference: row.provider_reference,
					payer_identifier: row.payer_identifier,
				})),
			}).toEqual({
				confirmStatus: PaymentIntentStatus.PROCESSING,
				afterConfirm: [
					{
						status: "STARTED",
						raw: { initiation_attempt: initiationAttempt(confirmed) },
						provider: "DARAJA",
						network: "mpesa",
						account: SHORT_CODE,
						flow: "PUSH_PROMPT",
						payer_identifier: PHONE,
						amount: AMOUNT,
					},
				],
				promptedMetadata: {
					checkout_request_id: "ws_CO_ROW_1",
					prompt_attempt: initiationAttempt(confirmed),
					initiation_sent_attempt: initiationAttempt(confirmed),
					prompt_phone_numbers: { ws_CO_ROW_1: PHONE },
				},
				promptedTransaction: "ws_CO_ROW_1",
				rows: [
					{
						status: "FAILED",
						raw: expect.objectContaining({
							initiation_attempt: initiationAttempt(confirmed),
						}),
						provider_reference: "ws_CO_ROW_1",
						payer_identifier: PHONE,
					},
					{
						status: "STARTED",
						raw: { initiation_attempt: initiationAttempt(retried) },
						provider_reference: null,
						payer_identifier: NEW_PHONE,
					},
				],
			});
			expect(initiationAttempt(retried)).not.toBe(initiationAttempt(confirmed));
		});

		test("a confirmed, an outcome-unknown and a superseded STK payment stay readable by the provider_metadata readers", async () => {
			const prompted = await promptedIntent("ws_CO_LIVE_1");

			const unknown = await h.createIntent(PHONE);
			await h.confirm(unknown);
			h.pushPlans.push({ kind: "hang_up" });
			await h.runInitiations();

			const superseded = await h.createIntent(PHONE);
			await h.confirm(superseded);
			const firstKey = initiationAttempt(await h.intentOf(superseded));
			const late = Promise.withResolvers<ReturnType<typeof acceptedPush>>();
			h.pushPlans.push({ kind: "time_out", late });
			await h.runInitiations();
			await h.sweepUnconfirmed(superseded);
			await h.patch(superseded, { phone_number: NEW_PHONE });
			await h.confirm(superseded);
			h.pushPlans.push({ kind: "accept", checkoutRequestId: "ws_CO_NEW_1" });
			await h.runInitiations();
			late.resolve(acceptedPush("ws_CO_OLD_1"));
			await vi.waitFor(
				async () =>
					expect(
						earlierCheckoutRequestIds(await h.intentOf(superseded)),
					).toEqual(["ws_CO_OLD_1"]),
				{ timeout: 10_000 },
			);

			const promptedNow = await h.intentOf(prompted);
			const unknownIntent = await h.intentOf(unknown);
			const supersededIntent = await h.intentOf(superseded);
			const promptedRows = await h.attemptsOf(prompted);
			const unknownRows = await h.attemptsOf(unknown);
			const supersededRows = await h.attemptsOf(superseded);
			const latest = await h.db.internal.findLatestPaymentAttempts([
				superseded,
			]);

			expect({
				prompted: {
					status: promptedNow.status,
					phase: stkAttemptPhase(promptedNow, initiationAttempt(promptedNow)),
					transaction: promptedNow.provider_transaction_id,
					phones: promptPhoneNumbers(promptedNow),
					attempts: promptedRows.map((row) => [
						row.status,
						row.provider_reference,
					]),
				},
				unknown: {
					status: unknownIntent.status,
					phase: stkAttemptPhase(
						unknownIntent,
						initiationAttempt(unknownIntent),
					),
					outcomeUnknown: isInitiationOutcomeUnknown(
						unknownIntent.provider_metadata,
					),
					awaitsPrompt: awaitsUnrecordedStkPrompt(unknownIntent),
					error: unknownIntent.last_error?.code,
					attempts: unknownRows.map((row) => [row.status, row.last_error]),
				},
				superseded: {
					status: supersededIntent.status,
					currentPhase: stkAttemptPhase(
						supersededIntent,
						initiationAttempt(supersededIntent),
					),
					firstPhase: stkAttemptPhase(supersededIntent, firstKey),
					transaction: supersededIntent.provider_transaction_id,
					earlier: earlierCheckoutRequestIds(supersededIntent),
					phones: promptPhoneNumbers(supersededIntent),
					attempts: supersededRows.map((row) => [
						row.status,
						row.provider_reference,
						row.payer_identifier,
						row.raw,
					]),
					latest: latest.get(superseded)?.provider_reference,
				},
			}).toEqual({
				prompted: {
					status: PaymentIntentStatus.PROCESSING,
					phase: "prompt_stored",
					transaction: "ws_CO_LIVE_1",
					phones: { ws_CO_LIVE_1: PHONE },
					attempts: [["PENDING", "ws_CO_LIVE_1"]],
				},
				unknown: {
					status: PaymentIntentStatus.PROCESSING,
					phase: "outcome_unknown",
					outcomeUnknown: true,
					awaitsPrompt: true,
					error: "provider_outcome_unknown",
					attempts: [["OUTCOME_UNKNOWN", unknownIntent.last_error]],
				},
				superseded: {
					status: PaymentIntentStatus.PROCESSING,
					currentPhase: "prompt_stored",
					firstPhase: "superseded",
					transaction: "ws_CO_NEW_1",
					earlier: ["ws_CO_OLD_1"],
					phones: { ws_CO_OLD_1: PHONE, ws_CO_NEW_1: NEW_PHONE },
					attempts: [
						[
							"FAILED",
							"ws_CO_OLD_1",
							PHONE,
							expect.objectContaining({ initiation_attempt: firstKey }),
						],
						[
							"PENDING",
							"ws_CO_NEW_1",
							NEW_PHONE,
							expect.objectContaining({
								initiation_attempt: initiationAttempt(supersededIntent),
							}),
						],
					],
					latest: "ws_CO_NEW_1",
				},
			});
		});

		test("a late receipt callback and a late status result on a SUCCEEDED intent change only provider_metadata, last_error and updated_at", async () => {
			const id = await promptedIntent("ws_CO_PAID_1");
			await h.runStatusChecks();
			await h.drainCallbacks();
			const paid = await h.intentOf(id);
			const before = await h.intentRow(id);
			const attemptsBefore = await h.attemptsOf(id);

			await h.queues.payment.obliterate({ force: true });
			const lateCallback: PaymentCallbackJobData = {
				provider: paid.provider,
				provider_account_id: SHORT_CODE,
				payment_intent_id: id,
				provider_transaction_id: "ws_CO_PAID_1",
				provider_event_id: "EVT_LATE_RECEIPT",
				provider_event_payload_hash: "hash_late_receipt",
				result_code: 0,
				result_description: "The service request is processed successfully.",
				amount: AMOUNT,
			};
			await h.queues.payment.add("callback", {
				type: "callback",
				data: {
					...lateCallback,
					provider_receipt_number: "TKL4TE0001",
					receipt_verified: true,
				},
			});
			await h.queues.payment.add("callback", {
				type: "callback",
				data: {
					...lateCallback,
					provider_event_id: "EVT_LATE_STATUS",
					provider_event_payload_hash: "hash_late_status",
					result_description:
						"Recovered via provider status query (status_poll sweep).",
				},
			});
			await h.drainCallbacks();
			const after = await h.intentRow(id);

			expect({
				status: paid.status,
				receipt: providerMetadataRecord(await h.intentOf(id))
					.provider_receipt_number,
				frozen: withoutWritable(after),
				attempts: (await h.attemptsOf(id)).map((row) => [
					row.status,
					row.provider_reference,
					row.updated_at,
				]),
			}).toEqual({
				status: PaymentIntentStatus.SUCCEEDED,
				receipt: "TKL4TE0001",
				frozen: withoutWritable(before),
				attempts: attemptsBefore.map((row) => [
					"SUCCEEDED",
					"ws_CO_PAID_1",
					row.updated_at,
				]),
			});
		});

		test("PATCH phone_number on a FAILED intent serves the intent's columns and the failed attempt keeps the prompted phone", async () => {
			const id = await failedIntent("ws_CO_FAIL_1");

			const patched = await h.patch(id, { phone_number: NEW_PHONE });
			const stored = await h.intentOf(id);
			const retrieved = await h.retrieve(id);

			expect({
				patched: JSON.stringify(patched),
				retrieved: JSON.stringify(retrieved),
				phone: stored.phone_number,
				status: stored.status,
				attempts: (await h.attemptsOf(id)).map((row) => [
					row.status,
					row.payer_identifier,
					row.provider_reference,
				]),
			}).toEqual({
				patched: JSON.stringify(stored),
				retrieved: JSON.stringify(stored),
				phone: NEW_PHONE,
				status: PaymentIntentStatus.FAILED,
				attempts: [["FAILED", PHONE, "ws_CO_FAIL_1"]],
			});
		});

		test("a failed STK result fails the intent and its attempt with the same error", async () => {
			const id = await failedIntent("ws_CO_FAIL_2");

			const intent = await h.intentOf(id);
			const [attempt, ...rest] = await h.attemptsOf(id);

			expect({
				status: intent.status,
				error: intent.last_error?.code,
				attempt: attempt?.status,
				attemptError: attempt?.last_error,
				rest,
			}).toEqual({
				status: PaymentIntentStatus.FAILED,
				error: intent.last_error?.code,
				attempt: "FAILED",
				attemptError: intent.last_error,
				rest: [],
			});
			expect(intent.last_error?.provider_code).toBe("1032");
		});
	},
);
