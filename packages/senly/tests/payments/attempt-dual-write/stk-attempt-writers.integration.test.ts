import { setDefaultTimeout } from "bun:test";

import { AuditActor, PaymentIntentStatus } from "@senly/shared";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { runWithTransaction } from "@/core/context";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { cancelUnsentPaymentIntentInTransaction } from "@/core/invoices/void-invoice";
import {
	currentPromptRound,
	readAttemptRound,
	wasPromptSent,
} from "@/core/payments/attempts/attempt-rounds";
import { resolveConfirm } from "@/core/payments/attempts/resolve-confirm";
import { enqueueAttemptSendOrFail } from "@/core/payments/attempts/send-attempt";
import type { PaymentAttemptRecord } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { MIGRATED_ENGINES } from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";
import { seedStkPrompt } from "@/test-support/stk-prompt-attempts";

import type { StkHarness } from "./stk-harness";
import { startStkHarness, stkCallbackBody } from "./stk-harness";

const PHONE = "+254708374149";
const NEW_PHONE = "+254711000111";

const rowOf = (attempt: PaymentAttemptRecord) => ({
	status: attempt.status,
	flow: attempt.flow,
	provider_reference: attempt.provider_reference,
	payer_identifier: attempt.payer_identifier,
});

const prompt = (status: string, reference: string | null, phone = PHONE) => ({
	status,
	flow: "PUSH_PROMPT",
	provider_reference: reference,
	payer_identifier: phone,
});

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"Daraja payments write their payment attempts at each event on %s",
	(engine) => {
		setDefaultTimeout(60_000);
		let h: StkHarness;

		beforeAll(async () => {
			h = await startStkHarness(engine);
		}, 300_000);

		afterAll(async () => {
			await h?.teardown();
		}, 60_000);

		beforeEach(async () => {
			await h.reset();
		});

		afterEach(() => {
			vi.restoreAllMocks();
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

		const canceledWhilePrompting = async (checkoutRequestId: string) => {
			const id = await h.createIntent(PHONE);
			await h.confirm(id);
			h.pushPlans.push({
				kind: "accept",
				checkoutRequestId,
				beforeAnswer: async () => {
					await h.cancel(id);
				},
			});
			await h.runInitiations();
			return id;
		};

		const refuseQueueing = () =>
			vi
				.spyOn(h.queues.payment, "add")
				.mockRejectedValueOnce(new Error("Redis connection refused"));

		test("canceling a prompted payment supersedes its pending attempt", async () => {
			const id = await promptedIntent("ws_CO_CANCEL_1");

			await h.cancel(id);

			expect((await h.attemptsOf(id)).map(rowOf)).toEqual([
				prompt("SUPERSEDED", "ws_CO_CANCEL_1"),
			]);
		});

		test("a confirm whose prompt job cannot be queued goes back to REQUIRES_CONFIRMATION and fails its unsent attempt", async () => {
			const id = await h.createIntent(PHONE);
			refuseQueueing();

			await expect(h.confirm(id)).rejects.toThrow();

			expect({
				status: (await h.intentOf(id)).status,
				attempts: (await h.attemptsOf(id)).map(rowOf),
			}).toEqual({
				status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
				attempts: [prompt("FAILED", null)],
			});
		});

		test("a prompt job that cannot be queued returns the payment to REQUIRES_CONFIRMATION and fails its unsent attempt", async () => {
			const id = await h.createIntent(PHONE);
			const confirmed = await h.db.internal.confirmPaymentIntent(id);
			if (!confirmed) throw new Error("the intent could not be confirmed");
			const route = await resolveConfirm(h.context, {
				intent: { ...confirmed, id: null },
				paymentMethod: { provider: "daraja", phone: PHONE },
			});
			refuseQueueing();

			await expect(
				enqueueAttemptSendOrFail(h.context, h.queues, route, confirmed),
			).rejects.toThrow("Redis connection refused");

			expect({
				status: (await h.intentOf(id)).status,
				attempts: (await h.attemptsOf(id)).map(rowOf),
			}).toEqual({
				status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
				attempts: [prompt("FAILED", null)],
			});
		});

		test("a prompt reference another payment's attempt holds is kept in the new attempt's raw record", async () => {
			const holder = await promptedIntent("ws_CO_HELD_1");
			const id = await h.createIntent(PHONE);
			await h.db.internal.confirmPaymentIntent(id);
			const key = currentPromptRound(await readAttemptRound(h.db.internal, id));

			await seedStkPrompt(h.context, id, "ws_CO_HELD_1", { key });

			expect({
				holder: (await h.attemptsOf(holder)).map(rowOf),
				attempts: (await h.attemptsOf(id)).map((attempt) => ({
					...rowOf(attempt),
					raw: attempt.raw,
				})),
			}).toEqual({
				holder: [prompt("PENDING", "ws_CO_HELD_1")],
				attempts: [
					{
						...prompt("PENDING", null),
						raw: {
							initiation_attempt: key,
							merchant_request_id: "mr_ws_CO_HELD_1",
							held_provider_reference: "ws_CO_HELD_1",
						},
					},
				],
			});
		});

		test("changing the phone of a failed payment writes no attempt and the next confirm prompts the new phone", async () => {
			const id = await failedIntent("ws_CO_PHONE_1");
			const failed = (await h.attemptsOf(id)).map(rowOf);

			await h.patch(id, { phone_number: NEW_PHONE });
			const afterPatch = (await h.attemptsOf(id)).map(rowOf);
			await h.confirm(id);
			h.pushPlans.push({ kind: "accept", checkoutRequestId: "ws_CO_PHONE_2" });
			await h.runInitiations();

			expect({
				failed,
				afterPatch,
				retried: (await h.attemptsOf(id)).map(rowOf),
			}).toEqual({
				failed: [prompt("FAILED", "ws_CO_PHONE_1")],
				afterPatch: [prompt("FAILED", "ws_CO_PHONE_1")],
				retried: [
					prompt("FAILED", "ws_CO_PHONE_1"),
					prompt("PENDING", "ws_CO_PHONE_2", NEW_PHONE),
				],
			});
		});

		test("a repeated success callback and a late failure callback leave a settled attempt unchanged", async () => {
			const id = await promptedIntent("ws_CO_REPEAT_1");
			await h.deliverStkCallback(
				stkCallbackBody("ws_CO_REPEAT_1", 0, PHONE, "TKREPEAT01"),
			);
			const settled = await h.attemptsOf(id);

			await h.deliverStkCallback(
				stkCallbackBody("ws_CO_REPEAT_1", 0, PHONE, "TKREPEAT01"),
			);
			expect(await h.attemptsOf(id)).toEqual(settled);
			h.queryResults.set("ws_CO_REPEAT_1", "1032");
			await h.deliverStkCallback(
				stkCallbackBody("ws_CO_REPEAT_1", 1032, PHONE),
			);

			expect({
				settled: settled.map(rowOf),
				after: await h.attemptsOf(id),
			}).toEqual({
				settled: [prompt("SUCCEEDED", "ws_CO_REPEAT_1")],
				after: settled,
			});
		});

		test("a repeated success can supply a missing transaction date for receipt verification", async () => {
			const reference = "ws_CO_RECEIPT_DATE";
			const id = await promptedIntent(reference);
			const first = stkCallbackBody(reference, 0, PHONE, "TKDATE0001");
			const metadata = first.Body.stkCallback.CallbackMetadata!;
			metadata.Item = metadata.Item.filter(
				(item) => item.Name !== "TransactionDate",
			);
			await h.deliverStkCallback(first);
			const [settled] = await h.attemptsOf(id);
			expect(settled?.status).toBe("PENDING");
			expect(settled?.receipt_id).toBeNull();
			expect(settled?.reconciliation_required_at).toBeInstanceOf(Date);

			await h.deliverStkCallback(
				stkCallbackBody(reference, 0, PHONE, "TKDATE0001"),
			);
			const attempts = await h.attemptsOf(id);
			expect(attempts.map(rowOf)).toEqual([prompt("SUCCEEDED", reference)]);
			const receipt =
				await h.db.internal.findPaymentReceiptByProviderTransactionId(
					"daraja",
					"mpesa",
					"TKDATE0001",
				);
			expect(receipt).toMatchObject({
				status: "SETTLED",
				provider_transaction_time: "20261120060000",
			});
		});

		test("a prompt answer that arrives after a cancel names the canceled attempt and opens no live one", async () => {
			const id = await canceledWhilePrompting("ws_CO_INFLIGHT_1");

			expect({
				status: (await h.intentOf(id)).status,
				attempts: (await h.attemptsOf(id)).map(rowOf),
			}).toEqual({
				status: PaymentIntentStatus.CANCELED,
				attempts: [prompt("SUPERSEDED", "ws_CO_INFLIGHT_1")],
			});
		});

		test("an unknown send outcome that lands after a cancel opens no live attempt", async () => {
			const id = await h.createIntent(PHONE);
			await h.confirm(id);
			h.pushPlans.push({
				kind: "hang_up",
				beforeAnswer: async () => {
					await h.cancel(id);
				},
			});

			await h.runInitiations();

			expect({
				status: (await h.intentOf(id)).status,
				attempts: (await h.attemptsOf(id)).map(rowOf),
			}).toEqual({
				status: PaymentIntentStatus.CANCELED,
				attempts: [prompt("SUPERSEDED", null)],
			});
		});

		test("a verified late payment after cancellation preserves the receipt for review without reopening the intent", async () => {
			const id = await canceledWhilePrompting("ws_CO_LATEPAY_1");

			await h.deliverStkCallback(
				stkCallbackBody("ws_CO_LATEPAY_1", 0, PHONE, "TKLATEPAY1"),
			);

			expect({
				status: (await h.intentOf(id)).status,
				attempts: (await h.attemptsOf(id)).map(rowOf),
			}).toEqual({
				status: PaymentIntentStatus.CANCELED,
				attempts: [prompt("SUPERSEDED", "ws_CO_LATEPAY_1")],
			});
			const receipt =
				await h.db.internal.findPaymentReceiptByProviderTransactionId(
					"daraja",
					"mpesa",
					"TKLATEPAY1",
				);
			expect(receipt).toMatchObject({
				status: "NEEDS_REVIEW",
				amount: 150000,
				currency: "KES",
			});
			await h.deliverStkCallback(
				stkCallbackBody("ws_CO_LATEPAY_1", 0, PHONE, "TKLATEPAY1"),
			);
			expect(
				await h.db.select("payment_receipts", {
					payment_intent_id: stripPrefix(id),
				}),
			).toHaveLength(1);
			expect((await h.intentOf(id)).amount_received).toBe(0);
			expect((await h.attemptsOf(id))[0]?.receipt_id).toBe(
				addPrefix("payment_receipts", receipt!.id),
			);
		});

		test("a duplicate callback without a provider acknowledgment cannot settle a canceled payment", async () => {
			const phone = "+254722000333";
			const id = await h.createIntent(phone);
			await h.confirm(id);
			h.pushPlans.push({
				kind: "hang_up",
				beforeAnswer: async () => {
					await h.cancel(id);
				},
			});
			await h.runInitiations();
			const ledger = async () =>
				(
					await h.db.select("ledger_entries", {
						source_type: "payment_intent",
						source_id: stripPrefix(id),
					})
				).length;

			await h.deliverStkCallback(
				stkCallbackBody("ws_CO_UNKNOWN_CANCEL_1", 0, phone, "TKUNKCAN01"),
			);
			const booked = await ledger();
			await h.deliverStkCallback(
				stkCallbackBody("ws_CO_UNKNOWN_CANCEL_1", 0, phone, "TKUNKCAN01"),
			);

			expect({
				status: (await h.intentOf(id)).status,
				attempts: (await h.attemptsOf(id)).map(rowOf),
				booked,
				afterRepeat: await ledger(),
			}).toEqual({
				status: PaymentIntentStatus.CANCELED,
				attempts: [prompt("SUPERSEDED", null, phone)],
				booked: 0,
				afterRepeat: 0,
			});
		});

		test("two payments sharing a phone and amount cannot authorize an unacknowledged prompt", async () => {
			const phone = "+254722000444";
			const canceled = await h.createIntent(phone);
			await h.confirm(canceled);
			h.pushPlans.push({
				kind: "hang_up",
				beforeAnswer: async () => {
					await h.cancel(canceled);
				},
			});
			await h.runInitiations();
			const processing = await h.createIntent(phone);
			await h.confirm(processing);
			h.pushPlans.push({ kind: "hang_up" });
			await h.runInitiations();
			const ledger = async (id: string) =>
				(
					await h.db.select("ledger_entries", {
						source_type: "payment_intent",
						source_id: stripPrefix(id),
					})
				).length;

			await h.deliverStkCallback(
				stkCallbackBody("ws_CO_TIERED_1", 0, phone, "TKTIERED01"),
			);
			await h.deliverStkCallback(
				stkCallbackBody("ws_CO_TIERED_1", 0, phone, "TKTIERED01"),
			);

			expect({
				processing: (await h.intentOf(processing)).status,
				processingBooked: await ledger(processing),
				review: (await h.attemptsOf(processing))[0]?.reconciliation_required_at,
				canceled: (await h.intentOf(canceled)).status,
				canceledAttempts: (await h.attemptsOf(canceled)).map(rowOf),
				canceledBooked: await ledger(canceled),
			}).toEqual({
				processing: PaymentIntentStatus.PROCESSING,
				processingBooked: 0,
				review: expect.any(Date),
				canceled: PaymentIntentStatus.CANCELED,
				canceledAttempts: [prompt("SUPERSEDED", null, phone)],
				canceledBooked: 0,
			});
		});

		test("a send M-PESA refused after the payment was canceled counts as no prompt sent", async () => {
			const id = await h.createIntent(PHONE);
			await h.confirm(id);
			h.pushPlans.push({
				kind: "refuse",
				beforeAnswer: async () => {
					await h.cancel(id);
				},
			});
			await h.runInitiations();

			const intent = await h.intentOf(id);
			expect({
				status: intent.status,
				sentAt: (await h.attemptsOf(id)).map((attempt) => attempt.sent_at),
				promptSent: await wasPromptSent(h.db.internal, intent),
			}).toEqual({
				status: PaymentIntentStatus.CANCELED,
				sentAt: [null],
				promptSent: false,
			});
		});

		test("superseding a payment whose prompt ended closes its pending attempt", async () => {
			const id = await promptedIntent("ws_CO_ENDED_1");
			const live = await h.intentOf(id);

			await runWithTransaction(
				h.db.adapter,
				() =>
					cancelUnsentPaymentIntentInTransaction(
						h.context,
						live,
						{
							apiVersion: DEFAULT_VERSION,
							audit: { actor_type: AuditActor.API },
						},
						"payment_superseded",
					),
				{ requireTransaction: true },
			);

			expect((await h.attemptsOf(id)).map(rowOf)).toEqual([
				prompt("SUPERSEDED", "ws_CO_ENDED_1"),
			]);
		});

		test("an invoice paid through invoice pay and a confirm retried with another spelling of the phone store one payer, so the in-flight check by phone finds the invoice prompt", async () => {
			const { invoiceId, methodId } = await h.openInvoice(PHONE);
			await h.payOpenInvoice(invoiceId, methodId);
			h.pushPlans.push({
				kind: "accept",
				checkoutRequestId: "ws_CO_INVOICE_1",
			});
			await h.runInitiations();
			const invoiceIntentId = (await h.db.internal.findInvoiceById(invoiceId))
				?.payment_intent_id;
			if (!invoiceIntentId) throw new Error("invoice pay made no payment");

			const retryId = await h.createIntent("0708374149");
			await h.confirm(retryId);
			const [retry] = await h.attemptsOf(retryId);
			const inFlight = await h.db.internal.findLivePaymentIntentsInFlight(
				(await h.intentOf(retryId)).customer_id,
				retry?.payer_identifier ?? "",
			);

			expect({
				invoicePayers: (await h.attemptsOf(invoiceIntentId)).map(
					(attempt) => attempt.payer_identifier,
				),
				retryPayer: retry?.payer_identifier,
				invoicePromptInFlight: inFlight.some(
					(intent) => intent.id === invoiceIntentId,
				),
			}).toEqual({
				invoicePayers: [PHONE],
				retryPayer: PHONE,
				invoicePromptInFlight: true,
			});
		});
	},
);
