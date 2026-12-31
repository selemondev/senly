import { describe, expect, test, vi } from "vitest";

import { addPrefix } from "@/core/db/utils";
import { attemptCheckJobId } from "@/core/queue/queues/jobs";
import {
	handleAttemptCheck,
	handleAttemptSweep,
} from "@/core/queue/workers/neutral-payment-jobs";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

import {
	callbackFixture,
	expectNoCapture,
	requestPrompt,
} from "../../payments/attempt-dual-write/callback-fixture";
import { stkCallbackBody } from "../../payments/attempt-dual-write/stk-harness";

const original = "+254712345678";
const replacement = "+254722000111";
describe.skipIf(integrationUnavailableReason() !== null)(
	"late STK success after changing the phone number",
	() => {
		const merchant = callbackFixture();
		async function changePhone(receipt: string) {
			const h = merchant();
			const reference = "ws_CO_" + receipt;
			const id = await requestPrompt(h, original, reference);
			h.queryResults.set(reference, "1037");
			const [attempt] = await h.attemptsOf(id);
			const check = () =>
				handleAttemptCheck(
					{ attempt_id: attempt!.id, network: "mpesa" },
					h.deps,
				);
			await check();
			await h.patch(id, { phone_number: replacement });
			expect(await h.attemptsOf(id)).toMatchObject([
				{
					status: "FAILED",
					payer_identifier: original,
					provider_reference: reference,
				},
			]);
			h.queryResults.set(reference, "0");
			const success = stkCallbackBody(reference, 0, original, receipt);
			const receiptOf = () =>
				h.db.internal.findPaymentReceiptByProviderTransactionId(
					"daraja",
					"mpesa",
					receipt,
				);
			return {
				h,
				id,
				reference,
				check,
				success,
				receiptOf,
				jobId: attemptCheckJobId(attempt!.id),
			};
		}

		test("the old payer owns a verified late receipt after the intent phone changes", async () => {
			const { h, id, success, receiptOf } = await changePhone("TKLATE0001");
			await h.deliverStkCallback(success);
			expect(await receiptOf()).toMatchObject({
				payer_phone_number: original,
				status: "NEEDS_REVIEW",
				amount: 150000,
				currency: "KES",
			});
			expect((await h.intentOf(id)).status).toBe("REQUIRES_CONFIRMATION");
			await expectNoCapture(h, id);
		});

		test.each([replacement, "+254733999000"])(
			"a callback from %s cannot claim the earlier prompt",
			async (phone) => {
				const receipt = phone === replacement ? "TKLATE0002" : "TKLATE0003";
				const { h, id, reference, receiptOf } = await changePhone(receipt);
				await h.deliverStkCallback(
					stkCallbackBody(reference, 0, phone, receipt),
				);
				expect(await receiptOf()).toBeNull();
				expect((await h.intentOf(id)).status).toBe("REQUIRES_CONFIRMATION");
				await expectNoCapture(h, id);
			},
		);

		test.each(["PENDING", "FAILED"] as const)(
			"a late payment keeps the first payer while the second prompt is %s",
			async (status) => {
				const { h, id, reference, success, receiptOf } = await changePhone(
					status === "PENDING" ? "TKLATE0004" : "TKLATE0005",
				);
				const current = reference + "_retry";
				await h.confirm(id);
				h.pushPlans.push({ kind: "accept", checkoutRequestId: current });
				await h.runInitiations();
				if (status === "FAILED") {
					h.queryResults.set(current, "1032");
					await h.deliverStkCallback(
						stkCallbackBody(current, 1032, replacement),
					);
				}
				await h.deliverStkCallback(success);
				const receipt = await receiptOf();
				expect(receipt).toMatchObject({
					payer_phone_number: original,
					status: "NEEDS_REVIEW",
				});
				expect(await h.attemptsOf(id)).toMatchObject([
					{
						status: "FAILED",
						provider_reference: reference,
						payer_identifier: original,
						receipt_id: addPrefix("payment_receipts", receipt!.id),
					},
					{
						status,
						provider_reference: current,
						payer_identifier: replacement,
						receipt_id: null,
					},
				]);
				expect((await h.intentOf(id)).status).toBe(
					status === "PENDING" ? "PROCESSING" : "REQUIRES_CONFIRMATION",
				);
				await expectNoCapture(h, id);
			},
		);

		test("the sweep recovers a verified late receipt when its queue write fails after a phone change", async () => {
			const { h, id, check, success, receiptOf, jobId } =
				await changePhone("TKLATE0006");
			await (await h.queues.payment.getJob(jobId))?.remove();
			const queue = vi
				.spyOn(h.queues.payment, "add")
				.mockRejectedValueOnce(new Error("Redis unavailable"));
			try {
				const response = await h.deliverStkCallback(success, h.callbackUrl());
				expect(await response.json()).toMatchObject({ ResultCode: 0 });
			} finally {
				queue.mockRestore();
			}
			expect(await h.queues.payment.getJob(jobId)).toBeUndefined();
			await handleAttemptSweep(h.db.internal, h.queues);
			expect((await h.queues.payment.getJob(jobId))?.data.type).toBe(
				"attempt_check",
			);
			await check();
			expect(await receiptOf()).toMatchObject({
				payer_phone_number: original,
				status: "NEEDS_REVIEW",
			});
			await expectNoCapture(h, id);
		});
	},
);
