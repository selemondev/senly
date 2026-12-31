import { expect, test } from "vitest";

import { defineSenlyPlugin } from "@/core/plugins/types";
import type { SmsMessage, SmsJobData } from "@/core/sms/sender";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const receipt: SmsJobData = {
	type: "invoice.paid",
	to: "+254708500001",
	customer_id: "cus_sms",
	data: {
		invoice_number: "INV-01",
		invoice_id: "in_test",
		receipt_link: null,
		amount_paid: 5000,
		payment_lines: [],
	},
};
test.skipIf(testClockUnavailable() !== null)(
	"a plugin can request a receipt with a stable key, and retries keep its exact text",
	async () => {
		const messages: SmsMessage[] = [];
		let renders = 0;
		const app = await createTestClockApp({
			plugins: [defineSenlyPlugin({ id: "receipts" })],
			sms: {
				async send(message) {
					messages.push(message);
					return messages.length === 1
						? { type: "not_sent", retryAfterMs: 10 }
						: { type: "accepted" };
				},
				async handler(request) {
					return new Response(null, {
						status: request.method === "POST" ? 204 : 405,
					});
				},
			},
			smsWriters: {
				async invoicePaid({ invoice }) {
					return ` Private receipt ${invoice.number} ${++renders} `;
				},
				benefitsReady() {
					return null;
				},
				subscriptionCanceled() {
					return " ";
				},
			},
		});
		try {
			const sms = app.context.plugins.find((plugin) => plugin.id === "receipts")
				?.pluginContext.sms;
			if (!sms) throw new Error("Missing plugin SMS sender.");
			const key = { idempotencyKey: "plugin:receipt:1" };
			await expect(
				sms.enqueue({ ...receipt, to: "person@example.test" }, key),
			).rejects.toThrow("E.164");
			const job = await sms.enqueue(receipt, key);
			if (!job) throw new Error("Missing SMS job.");
			await app.waitFor(
				() => job.getState(),
				(state) => state === "completed",
			);
			expect(renders).toBe(1);
			expect(messages).toHaveLength(2);
			expect(messages[0]?.text).toBe(" Private receipt INV-01 1 ");
			expect(messages[1]).toEqual(messages[0]);
			const duplicate = await sms.enqueue(receipt, key);
			expect(duplicate?.id).toBe(job.id);
			const stored = await app.context.internalQueues?.sms?.getJob(job.id!);
			expect(stored?.data.submission).toEqual(expect.any(String));
			expect(JSON.stringify(stored?.data)).not.toContain("Private receipt");
			const skip = await sms.enqueue(
				{
					...receipt,
					type: "benefits.ready",
					data: { portal_link: "https://example.test/" },
				},
				{ idempotencyKey: "skip" },
			);
			if (!skip) throw new Error("Missing SMS job.");
			await app.waitFor(
				() => skip.getState(),
				(state) => state === "completed",
			);
			const invalid = await sms.enqueue(
				{
					...receipt,
					type: "subscription.canceled",
					data: { subscription_id: "sub_test" },
				},
				{ idempotencyKey: "invalid" },
			);
			if (!invalid) throw new Error("Missing SMS job.");
			await app.waitFor(
				() => invalid.getState(),
				(state) => state === "failed",
			);
			expect(messages).toHaveLength(2);
			expect(
				(await app.request("POST", "/sms/test/west/status", {})).status,
			).toBe(204);
		} finally {
			await app.teardown();
		}
	},
	120000,
);
