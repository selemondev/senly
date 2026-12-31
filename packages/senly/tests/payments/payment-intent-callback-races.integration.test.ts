import { describe, expect, test, vi } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { attemptCheckJobId } from "@/core/queue/queues/jobs";
import {
	handleAttemptCheck,
	handleAttemptSweep,
} from "@/core/queue/workers/neutral-payment-jobs";
import { MIGRATED_ENGINES } from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import {
	callbackFixture,
	expectNoCapture,
} from "./attempt-dual-write/callback-fixture";
import { stkCallbackBody } from "./attempt-dual-write/stk-harness";

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"registered STK callbacks racing invoice payment on %s",
	(engine) => {
		const merchant = callbackFixture(engine);
		async function prompt(
			receipt: string,
			phone: string,
			status: "PENDING" | "SUPERSEDED" = "PENDING",
		) {
			const h = merchant();
			const { invoiceId, methodId } = await h.openInvoice(phone);
			const id = await h.payOpenInvoice(invoiceId, methodId);
			const reference = "ws_CO_" + receipt;
			h.pushPlans.push({
				kind: "accept",
				checkoutRequestId: reference,
				beforeAnswer: async () => {
					if (status === "SUPERSEDED") await h.cancel(id);
				},
			});
			await h.runInitiations();
			const [attempt] = await h.attemptsOf(id);
			expect(attempt?.status).toBe(status);
			const success = stkCallbackBody(reference, 0, phone, receipt);
			const check = () =>
				handleAttemptCheck(
					{ attempt_id: attempt!.id, network: "mpesa" },
					h.deps,
				);
			const send = async (body = success) => {
				const response = await h.deliverStkCallback(body, h.callbackUrl());
				expect(await response.json()).toMatchObject({ ResultCode: 0 });
			};
			const snapshot = async () => {
				const intent = await h.intentOf(id);
				const invoice = await h.db.internal.findInvoiceById(invoiceId);
				const entries = await h.db.select("ledger_entries", {
					source_type: "payment_intent",
					source_id: stripPrefix(id),
				});
				const events = await h.db.select("events", {
					type: "payment_intent.succeeded",
					object_id: stripPrefix(id),
				});
				const refunds = await h.db.select("refunds", {
					payment_intent_id: stripPrefix(id),
				});
				const receipts = await h.db.select("payment_receipts", {
					payment_intent_id: stripPrefix(id),
				});
				return {
					intent: intent.status,
					amountReceived: intent.amount_received,
					currency: intent.currency,
					invoice: invoice?.status,
					amountPaid: invoice?.amount_paid,
					captureGroups: new Set(entries.map((row) => row.entry_group_id)).size,
					succeededEvents: events.length,
					refunds: refunds.length,
					receipts: receipts.map((row) => [
						row.status,
						row.provider_transaction_id,
					]),
				};
			};
			return {
				h,
				id,
				phone,
				reference,
				send,
				check,
				snapshot,
				jobId: attemptCheckJobId(attempt!.id),
			};
		}
		const settledOnce = (receipt: string) => ({
			intent: "SUCCEEDED",
			amountReceived: 150000,
			currency: "KES",
			invoice: "PAID",
			amountPaid: 150000,
			captureGroups: 1,
			succeededEvents: 1,
			refunds: 0,
			receipts: [["SETTLED", receipt]],
		});
		const unpaid = {
			amountReceived: 0,
			currency: "KES",
			invoice: "OPEN",
			amountPaid: 0,
			captureGroups: 0,
			succeededEvents: 0,
			refunds: 0,
		};

		test("eight simultaneous deliveries and checks capture one payment and settle its invoice once", async () => {
			const { send, check, snapshot } = await prompt(
				"TKRACES001",
				"+254711222331",
			);
			await Promise.all(Array.from({ length: 8 }, () => send()));
			await Promise.all(Array.from({ length: 8 }, () => check()));
			expect(await snapshot()).toEqual(settledOnce("TKRACES001"));
		});

		test("conflicting success and failure callbacks arriving together require review before settlement", async () => {
			const { h, id, phone, reference, send, check, snapshot } = await prompt(
				"TKRACES002",
				"+254711222332",
			);
			await Promise.all([
				send(stkCallbackBody(reference, 1032, phone)),
				send(),
			]);
			await check();
			expect(await h.attemptsOf(id)).toMatchObject([
				{ status: "PENDING", reconciliation_required_at: expect.any(Date) },
			]);
			expect(await snapshot()).toEqual({
				...unpaid,
				intent: "PROCESSING",
				receipts: [],
			});
		});

		test("a merchant cancellation racing verified success retains one receipt with a single owner", async () => {
			const { h, id, send, check, snapshot } = await prompt(
				"TKRACES003",
				"+254711222333",
			);
			await send();
			const [cancellation, verification] = await Promise.allSettled([
				h.cancel(id),
				check(),
			]);
			expect(verification.status).toBe("fulfilled");
			if (cancellation.status === "rejected")
				expect(await snapshot()).toEqual(settledOnce("TKRACES003"));
			else
				expect(await snapshot()).toEqual({
					...unpaid,
					intent: "CANCELED",
					receipts: [["NEEDS_REVIEW", "TKRACES003"]],
				});
		});

		async function queueDown(
			{ h, jobId, send }: Awaited<ReturnType<typeof prompt>>,
			body?: ReturnType<typeof stkCallbackBody>,
		) {
			const original = await h.queues.payment.getJob(jobId);
			await original?.remove();
			const queue = vi
				.spyOn(h.queues.payment, "add")
				.mockRejectedValueOnce(new Error("Redis unavailable"));
			try {
				await send(body);
			} finally {
				queue.mockRestore();
			}
			expect(await h.queues.payment.getJob(jobId)).toBeUndefined();
		}
		async function recover({
			h,
			jobId,
			check,
		}: Awaited<ReturnType<typeof prompt>>) {
			await handleAttemptSweep(h.db.internal, h.queues);
			expect((await h.queues.payment.getJob(jobId))?.data.type).toBe(
				"attempt_check",
			);
			await check();
		}
		test("a durable callback survives a lost queue write without another prompt", async () => {
			const payment = await prompt("TKRACES004", "+254711222334");
			await queueDown(payment);
			await expectNoCapture(payment.h, payment.id);
			await recover(payment);
			expect(await payment.snapshot()).toEqual(settledOnce("TKRACES004"));
			expect(payment.h.sends).toHaveLength(1);
		});
		test("cancellation preserves a callback saved while the queue was down", async () => {
			const payment = await prompt("TKRACES007", "+254711222337");
			await queueDown(payment);
			await payment.h.cancel(payment.id);
			await recover(payment);
			expect(await payment.snapshot()).toEqual({
				...unpaid,
				intent: "CANCELED",
				receipts: [["NEEDS_REVIEW", "TKRACES007"]],
			});
			expect(payment.h.sends).toHaveLength(1);
		});
		test.each([
			["PENDING", false, "TKRACES005", "+254711222335"],
			["SUPERSEDED", false, "TKRACES006", "+254711222336"],
			["PENDING", true, "TKRACES008", "+254711222338"],
		] as const)(
			"an in-flight failed query for a %s attempt cannot discard a fresh callback during a queue outage (failure replay %s)",
			async (status, replay, receipt, phone) => {
				const payment = await prompt(receipt, phone, status);
				const { h, reference, id } = payment;
				const failure = stkCallbackBody(reference, 1037, phone);
				if (replay) await payment.send(failure);
				const initial = Promise.withResolvers<string>();
				h.queryResults.set(reference, initial.promise);
				const pending = payment.check();
				try {
					await vi.waitFor(() => expect(h.queried).toContain(reference), {
						timeout: 10000,
						interval: 20,
					});
					await queueDown(payment);
					if (replay) await queueDown(payment, failure);
				} finally {
					initial.resolve("1037");
					await pending;
				}
				h.queryResults.set(reference, "0");
				await recover(payment);
				expect(
					await h.db.internal.findPaymentReceiptByProviderTransactionId(
						"daraja",
						"mpesa",
						receipt,
					),
				).toMatchObject({
					status: "NEEDS_REVIEW",
					amount: 150000,
					currency: "KES",
				});
				await expectNoCapture(h, id);
				expect(h.sends).toHaveLength(1);
			},
		);
	},
);
