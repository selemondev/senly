import { describe, expect, test } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { integrationUnavailableReason } from "@/test-support/pg-harness";

import {
	callbackFixture,
	expectNoCapture,
} from "./attempt-dual-write/callback-fixture";
import { stkCallbackBody } from "./attempt-dual-write/stk-harness";

describe.skipIf(integrationUnavailableReason() !== null)(
	"late invoice payments with terminal-state triggers on PostgreSQL",
	() => {
		const merchant = callbackFixture();

		async function pay(receipt: string, phone: string) {
			const h = merchant();
			const { invoiceId, methodId } = await h.openInvoice(phone);
			const id = await h.payOpenInvoice(invoiceId, methodId);
			const reference = "ws_CO_" + receipt;
			h.pushPlans.push({ kind: "accept", checkoutRequestId: reference });
			await h.runInitiations();
			const success = () => stkCallbackBody(reference, 0, phone, receipt);
			return { h, id, invoiceId, methodId, success };
		}
		test.each([
			["TKPAYER011", "+254711111111", 254711111111, "PAID"],
			["TKPAYER012", "+254711111112", 254711111113, "OPEN"],
		] as const)(
			"receipt %s for %s with reported payer %i leaves the invoice %s",
			async (receipt, phone, reported, status) => {
				const { h, id, invoiceId, success } = await pay(receipt, phone);
				const body = success();
				body.Body.stkCallback.CallbackMetadata!.Item.find(
					(item) => item.Name === "PhoneNumber",
				)!.Value = reported;
				await h.deliverStkCallback(body);
				expect(await h.db.internal.findInvoiceById(invoiceId)).toMatchObject({
					status,
					amount_paid: status === "PAID" ? 150000 : 0,
					currency: "KES",
				});
				expect((await h.intentOf(id)).status).toBe(
					status === "PAID" ? "SUCCEEDED" : "PROCESSING",
				);
			},
		);

		test.each([
			["OPEN", "TKCANCEL01", "+254712345671"],
			["VOID", "TKCANCEL02", "+254712345672"],
			["PAID", "TKCANCEL03", "+254712345673"],
		] as const)(
			"a customer payment after API cancellation preserves the %s invoice and records the receipt once",
			async (status, receipt, phone) => {
				const { h, id, invoiceId, methodId, success } = await pay(
					receipt,
					phone,
				);
				await h.cancel(id);
				expect((await h.intentOf(id)).status).toBe("CANCELED");
				if (status === "VOID") {
					await h.db.update(
						"invoices",
						{ status, voided_at: new Date() },
						{ id: stripPrefix(invoiceId) },
					);
				}
				if (status === "PAID") {
					const winner = await h.payOpenInvoice(invoiceId, methodId);
					h.pushPlans.push({
						kind: "accept",
						checkoutRequestId: "ws_CO_WINNER",
					});
					await h.runInitiations();
					await h.deliverStkCallback(
						stkCallbackBody("ws_CO_WINNER", 0, phone, "TKWINNER01"),
					);
					expect((await h.intentOf(winner)).status).toBe("SUCCEEDED");
				}
				const before = await h.db.internal.findInvoiceById(invoiceId);
				expect(before?.status).toBe(status);
				await h.deliverStkCallback(success());
				await h.deliverStkCallback(success());
				expect(await h.db.internal.findInvoiceById(invoiceId)).toMatchObject({
					status,
					payment_intent_id: before!.payment_intent_id,
					amount_paid: status === "PAID" ? 150000 : 0,
					amount_due: status === "PAID" ? 0 : 150000,
					currency: "KES",
				});
				expect((await h.intentOf(id)).status).toBe("CANCELED");
				await expectNoCapture(h, id);
				expect(
					await h.db.select("payment_receipts", {
						payment_intent_id: stripPrefix(id),
					}),
				).toMatchObject([
					{
						provider_transaction_id: receipt,
						status: "NEEDS_REVIEW",
						currency: "KES",
					},
				]);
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
				expect(
					await h.db.select("refunds", { payment_intent_id: stripPrefix(id) }),
				).toEqual([]);
			},
		);

		test("a different callback after a held receipt cannot reopen payment processing", async () => {
			const phone = "+254712345675";
			const { h, id, success } = await pay("TKFREEZE02", phone);
			await h.cancel(id);
			await h.deliverStkCallback(success());
			const later = stkCallbackBody("ws_CO_TKFREEZE02", 1032, phone);
			for (let i = 0; i < 2; i++)
				expect(
					(await h.deliverStkCallback(later, h.callbackUrl())).status,
				).toBe(200);
			const recorded = await h.db.select("provider_event_records", {
				payment_intent_id: stripPrefix(id),
				provider: "daraja",
			});
			expect(
				recorded
					.filter((row) =>
						String(row.event_type).startsWith("provider.callback."),
					)
					.map((row) => row.status)
					.sort(),
			).toEqual(["ignored", "processed"]);
			expect(
				await h.db.select("payment_receipts", {
					payment_intent_id: stripPrefix(id),
				}),
			).toMatchObject([{ status: "NEEDS_REVIEW" }]);
			await expectNoCapture(h, id);
		});

		test("a missing receipt delays settlement until a matching success supplies it", async () => {
			const { h, id, invoiceId, success } = await pay(
				"TKFREEZE01",
				"+254712345674",
			);
			const incomplete = success();
			const metadata = incomplete.Body.stkCallback.CallbackMetadata!;
			metadata.Item = metadata.Item.filter(
				(item) => item.Name !== "MpesaReceiptNumber",
			);
			await h.deliverStkCallback(incomplete);
			await expectNoCapture(h, id);
			expect((await h.db.internal.findInvoiceById(invoiceId))?.status).toBe(
				"OPEN",
			);
			await h.deliverStkCallback(success());
			expect((await h.intentOf(id)).status).toBe("SUCCEEDED");
			const changed = success();
			changed.Body.stkCallback.CallbackMetadata!.Item.find(
				(item) => item.Name === "MpesaReceiptNumber",
			)!.Value = "TKFREEZE02";
			await h.deliverStkCallback(changed);
			expect(
				await h.db.select("payment_receipts", {
					payment_intent_id: stripPrefix(id),
				}),
			).toMatchObject([
				{ provider_transaction_id: "TKFREEZE01", status: "SETTLED" },
			]);
			expect(await h.db.internal.findInvoiceById(invoiceId)).toMatchObject({
				status: "PAID",
				amount_paid: 150000,
				currency: "KES",
			});
		});
	},
);
