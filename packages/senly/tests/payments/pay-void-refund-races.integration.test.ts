import { randomUUID } from "node:crypto";

import { describe, expect, test, vi } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import {
	darajaRefundFixture,
	refundUnavailable,
} from "@/test-support/daraja-refund";

import { callbackFixture } from "./attempt-dual-write/callback-fixture";

describe.skipIf(refundUnavailable !== null)(
	"concurrent invoice and payment requests on PostgreSQL and Redis",
	() => {
		const merchant = callbackFixture();

		test("pay and void of one open invoice arriving together never leave a prompt open on a voided invoice", async () => {
			const h = merchant();
			const invoices = await Promise.all(
				Array.from({ length: 10 }, (_, i) => h.openInvoice("+25471100011" + i)),
			);
			const outcomes = await Promise.all(
				invoices.map(({ invoiceId, methodId }) =>
					Promise.allSettled([
						h.payOpenInvoice(invoiceId, methodId),
						h.billing.invoices.void(
							{ id: invoiceId },
							{ idempotencyKey: randomUUID() },
						),
					]),
				),
			);
			const expectedPrompts: string[] = [];
			for (const [i, [pay, cancel]] of outcomes.entries()) {
				const { invoiceId } = invoices[i]!;
				const invoice = await h.db.internal.findInvoiceById(invoiceId);
				const intents = await h.db.select("payment_intents", {
					invoice_id: stripPrefix(invoiceId),
				});
				if (invoice?.status === "VOID") {
					expect(cancel.status).toBe("fulfilled");
					expect(pay).toMatchObject({
						status: "rejected",
						reason: { errorCode: "INVOICE_ALREADY_VOIDED" },
					});
					expect(
						intents.filter((intent) => intent.status === "PROCESSING"),
					).toEqual([]);
				} else {
					expect(invoice?.status).toBe("OPEN");
					expect(pay.status).toBe("fulfilled");
					expect(cancel).toMatchObject({
						status: "rejected",
						reason: { errorCode: "PAYMENT_IN_PROGRESS" },
					});
					expect(
						intents.filter((intent) => intent.status === "PROCESSING"),
					).toHaveLength(1);
					h.pushPlans.push({ kind: "accept", checkoutRequestId: "race-" + i });
					expectedPrompts.push("25471100011" + i);
				}
			}
			await h.runInitiations();
			expect([...h.sends].sort()).toEqual(expectedPrompts);
		});

		test("a pay request whose invoice is voided between creating and confirming its payment intent is refused as voided", async () => {
			const h = merchant();
			const { invoiceId, methodId } = await h.openInvoice("+254711000121");
			const lock = h.db.internal.lockInvoice.bind(h.db.internal);
			const intercept = vi
				.spyOn(h.db.internal, "lockInvoice")
				.mockImplementationOnce(async (id) => {
					await h.db.update(
						"payment_intents",
						{ status: "CANCELED", canceled_at: new Date() },
						{
							invoice_id: stripPrefix(invoiceId),
							status: "REQUIRES_CONFIRMATION",
						},
					);
					await h.db.update(
						"invoices",
						{ status: "VOID", voided_at: new Date() },
						{ id: stripPrefix(invoiceId) },
					);
					return lock(id);
				});
			try {
				await expect(
					h.payOpenInvoice(invoiceId, methodId),
				).rejects.toMatchObject({ errorCode: "INVOICE_ALREADY_VOIDED" });
				expect(intercept).toHaveBeenCalled();
			} finally {
				intercept.mockRestore();
			}
			await h.runInitiations();
			expect(h.sends).toEqual([]);
		});

		test("two confirms of one payment intent sent together push one STK prompt", async () => {
			const h = merchant();
			const phones = Array.from({ length: 6 }, (_, i) => "+25470000008" + i);
			const ids = await Promise.all(
				phones.map((phone) => h.createIntent(phone)),
			);
			const outcomes = await Promise.all(
				ids.map((id) => Promise.allSettled([h.confirm(id), h.confirm(id)])),
			);
			for (const [index, pair] of outcomes.entries()) {
				expect(
					pair.filter((result) => result.status === "fulfilled"),
				).toHaveLength(1);
				expect(
					pair.find((result) => result.status === "rejected"),
				).toMatchObject({
					reason: { errorCode: "PAYMENT_INTENT_ALREADY_PROCESSING" },
				});
				expect(await h.attemptsOf(ids[index]!)).toHaveLength(1);
				h.pushPlans.push({
					kind: "accept",
					checkoutRequestId: "double-" + index,
				});
			}
			await h.runInitiations();
			expect([...h.sends].sort()).toEqual(
				phones.map((phone) => phone.slice(1)),
			);
		});
	},
);

describe.skipIf(refundUnavailable !== null)(
	"concurrent refunds on PostgreSQL and Redis",
	() => {
		const pay = darajaRefundFixture();
		test("four full refunds of one payment requested together create one refund", async () => {
			const sale = await pay(10_000);
			const outcomes = await Promise.allSettled(
				Array.from({ length: 4 }, () => sale.create()),
			);
			expect(
				outcomes.filter((result) => result.status === "fulfilled"),
			).toHaveLength(1);
			for (const result of outcomes)
				if (result.status === "rejected")
					expect(result.reason).toMatchObject({
						errorCode: "REFUND_AMOUNT_EXCEEDS_PAYMENT",
					});
			const { rows } = await sale.database.pool.query(
				"select amount,currency from refunds where payment_intent_id=$1",
				[stripPrefix(sale.intent.id)],
			);
			expect(rows).toEqual([{ amount: 10_000, currency: "KES" }]);
		});
	},
);
