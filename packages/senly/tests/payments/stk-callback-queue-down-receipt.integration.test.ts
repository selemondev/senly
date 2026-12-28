import { ApiError } from "@senly/errors";
import { describe, expect, test, vi } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import {
	handleAttemptSweep,
	handleAttemptCheck,
} from "@/core/queue/workers/neutral-payment-jobs";
import { prompt } from "@/test-support/configured-stk";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

import {
	callbackFixture,
	expectNoCapture,
} from "./attempt-dual-write/callback-fixture";

describe.skipIf(integrationUnavailableReason() !== null)(
	"durable STK callbacks",
	() => {
		const merchant = callbackFixture();
		test("a payment queue failure leaves a durable receipt for the sweep and a replay captures once", async () => {
			const h = merchant();
			const charge = await prompt(h, "TKQUEUE001");
			await h.queues.payment.obliterate({ force: true });
			const down = vi
				.spyOn(h.queues.payment, "add")
				.mockRejectedValue(new Error("Queue offline"));
			try {
				await charge.accept();
				expect(down).toHaveBeenCalled();
			} finally {
				down.mockRestore();
			}
			await expectNoCapture(h, charge.id);
			expect(
				await h.queues.payment.getJobs(["waiting", "delayed", "prioritized"]),
			).toHaveLength(0);
			expect(await handleAttemptSweep(h.db.internal, h.queues)).toMatchObject({
				enqueued: 1,
			});
			const [job] = await h.queues.payment.getJobs(["waiting", "prioritized"]);
			if (job?.data.type !== "attempt_check")
				throw new Error("Missing recovered check");
			expect(job.data.data.attempt_id).toBe(charge.attempt.id);
			await handleAttemptCheck(job.data.data, h.deps);
			await charge.accept();
			await charge.check();
			await charge.verifyCapture();
			expect(h.queried).toEqual([charge.reference]);
		});
		test.each([
			[25, new TypeError("fetch failed")],
			[
				60,
				Object.assign(new Error("The operation timed out."), {
					name: "TimeoutError",
				}),
			],
			[120, new ApiError("busy", "rate_limited", 429)],
			[360, new ApiError("down", "500.003.1001", 503)],
			[1440, new ApiError("bad", "invalid_request", 400)],
		] as const)(
			"a callback survives a %i minute query outage with bounded retries",
			async (minutes, failure) => {
				const h = merchant();
				const charge = await prompt(
					h,
					"TKQ" + String(minutes).padStart(7, "0"),
				);
				await charge.accept();
				const then = new Date(Date.now() - minutes * 60000);
				await h.db.update(
					"payment_attempts",
					{ created_at: then, sent_at: then },
					{ id: stripPrefix(charge.attempt.id) },
				);
				h.queryResults.set(charge.reference, failure);
				await expect(charge.check()).rejects.toThrow();
				await expectNoCapture(h, charge.id);
				expect(await charge.receipts()).toHaveLength(0);
				const [pending] = await charge.attempts();
				expect(pending?.status).toBe("PENDING");
				const delay =
					pending!.next_check_at!.getTime() - pending!.checked_at!.getTime();
				expect(delay).toBeGreaterThanOrEqual(15000);
				expect(delay).toBeLessThanOrEqual(3600000);
				if (minutes >= 60)
					expect(pending?.reconciliation_required_at).toBeInstanceOf(Date);
				h.queryResults.set(charge.reference, "0");
				await charge.check();
				await charge.verifyCapture();
			},
		);
		test("conflicting receipts received while the worker is down cannot be selected by delivery order", async () => {
			const h = merchant();
			const charge = await prompt(h, "TKQCONFL01");
			const other = charge.success();
			other.Body.stkCallback.CallbackMetadata!.Item.find(
				(item) => item.Name === "MpesaReceiptNumber",
			)!.Value = "TKQCONFL02";
			await charge.accept();
			await charge.accept(other);
			await charge.check();
			expect(await charge.receipts()).toHaveLength(0);
			expect(await charge.attempts()).toMatchObject([
				{ status: "PENDING", reconciliation_required_at: expect.any(Date) },
			]);
			await expectNoCapture(h, charge.id);
		});
		test("a query still pending after repeated checks neither drops nor prematurely books a receipt", async () => {
			const h = merchant();
			const charge = await prompt(h, "TKQRETRY01");
			await charge.accept();
			h.queryResults.set(charge.reference, "1001");
			for (let n = 0; n < 5; n++) {
				await charge.check();
				expect(await charge.attempts()).toMatchObject([
					{ next_check_at: expect.any(Date), receipt_id: null },
				]);
			}
			await expectNoCapture(h, charge.id);
			h.queryResults.set(charge.reference, "0");
			await charge.check();
			await charge.verifyCapture();
		});
	},
);
