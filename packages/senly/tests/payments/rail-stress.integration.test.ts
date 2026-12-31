import { randomUUID } from "node:crypto";

import { AuditActor, CreditNoteOutcome } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { createCreditNote } from "@/core/credit-notes/credit-notes";
import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { handleAttemptCheck } from "@/core/queue/workers/neutral-payment-jobs";
import { handleRefundSend } from "@/core/queue/workers/neutral-refunds";
import type { PaymentContext } from "@/core/types/context";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	paybill,
	paybillUnavailable,
	usePaybill,
} from "@/test-support/configured-paybill";
import { prompt } from "@/test-support/configured-stk";
import {
	darajaRefundFixture,
	refundUnavailable,
} from "@/test-support/daraja-refund";
import { partialFake } from "@/test-support/partial-fake";

import {
	callbackFixture,
	expectNoCapture,
} from "./attempt-dual-write/callback-fixture";
import { AMOUNT } from "./attempt-dual-write/configured-stk";
import { stkCallbackBody } from "./attempt-dual-write/stk-harness";

describe.skipIf(refundUnavailable !== null)(
	"concurrent Daraja prompts and settlement",
	() => {
		const merchant = callbackFixture();
		let seq = 0;
		const receipt = () => "TKR" + String(++seq).padStart(7, "0");
		test.each(["MerchantRequestID", "CheckoutRequestID"] as const)(
			"a mismatched %s never authorizes a payment",
			async (field) => {
				const h = merchant();
				const charge = await prompt(h, receipt());
				const body = charge.success();
				body.Body.stkCallback[field] = "incorrect";
				await charge.accept(body);
				await charge.check();
				expect(await charge.receipts()).toHaveLength(0);
				await expectNoCapture(h, charge.id);
			},
		);
		test.each([
			["failure first", "1032", 0],
			["success first", "0", 1032],
			["still processing", "1001", 0],
		] as const)(
			"contradictory reports (%s) remain open for reconciliation",
			async (_, query, code) => {
				const h = merchant();
				const charge = await prompt(h, receipt());
				h.queryResults.set(charge.reference, query);
				await charge.accept(
					stkCallbackBody(charge.reference, code, charge.phone, charge.receipt),
				);
				await charge.check();
				expect(await charge.attempts()).toMatchObject([
					{
						status: "PENDING",
						receipt_id: null,
						reconciliation_required_at: expect.any(Date),
					},
				]);
				await expectNoCapture(h, charge.id);
			},
		);
		test.each([0, 1, 4, 24, 48])(
			"a missing callback for %i hours cannot post a receipt or release a refund",
			async (hours) => {
				const h = merchant();
				const charge = await prompt(h, receipt());
				await h.db.update(
					"payment_attempts",
					{ created_at: new Date(Date.now() - hours * 3600000) },
					{ id: stripPrefix(charge.attempt.id) },
				);
				await charge.check();
				await expectNoCapture(h, charge.id);
				expect(await charge.receipts()).toHaveLength(0);
				expect(
					await h.db.select("refunds", {
						payment_intent_id: stripPrefix(charge.id),
					}),
				).toHaveLength(0);
				await charge.accept();
				await charge.check();
				await charge.verifyCapture();
			},
		);
		test.each([
			[2000, 2000],
			[2050, 2000],
			[50, 0],
		] as const)(
			"an invoice overpayment of %i KES minor units returns %i once",
			async (excess, returned) => {
				const h = merchant();
				const phone = "+25471" + String(++seq).padStart(7, "0");
				const { invoiceId } = await h.openInvoice(phone);
				const store = h.db.internal;
				const invoice = await store.findInvoiceById(invoiceId);
				const { id } = await store.createPaymentIntent({
					customer_id: invoice!.customer_id,
					amount: AMOUNT,
					currency: "KES",
					phone_number: phone,
					provider: "daraja",
				});
				const due = AMOUNT - excess;
				await createCreditNote(
					store,
					h.db.adapter,
					{
						invoice_id: invoiceId,
						amount: excess,
						outcome: CreditNoteOutcome.REDUCE_AMOUNT_DUE,
					},
					{
						apiVersion: DEFAULT_VERSION,
						audit: { actor_type: AuditActor.API },
						paymentRegistry: partialFake<PaymentContext["paymentRegistry"]>({
							router: () => ({ amountRules: () => ({ step: 1 }) }),
						}),
					},
				);
				await h.confirm(id);
				const reference = "ws_CO_" + receipt();
				h.pushPlans.push({ kind: "accept", checkoutRequestId: reference });
				await h.runInitiations();
				await h.db.update(
					"payment_intents",
					{ invoice_id: stripPrefix(invoiceId) },
					{ id: stripPrefix(id) },
				);
				const body = stkCallbackBody(reference, 0, phone, receipt());
				await h.deliverStkCallback(body);
				await h.deliverStkCallback(body);
				expect(await h.db.internal.findInvoiceById(invoiceId)).toMatchObject({
					status: "PAID",
					amount_paid: due,
					currency: "KES",
				});
				const rows = await h.db.select("refunds", {
					payment_intent_id: stripPrefix(id),
				});
				expect(
					rows.map((row) => ({
						amount: Number(row.amount),
						currency: row.currency,
					})),
				).toEqual(returned ? [{ amount: returned, currency: "KES" }] : []);
				expect(await checkLedgerConservation(h.db.adapter)).toEqual([]);
			},
		);
		test.each(["callback", "query", "both"] as const)(
			"parallel %s redeliveries debit clearing exactly once",
			async (order) => {
				const h = merchant();
				const charge = await prompt(h, receipt());
				if (order !== "callback") await charge.accept();
				const copies = Array.from({ length: 12 });
				if (order === "query")
					await Promise.all(copies.map(() => charge.check()));
				else if (order === "callback")
					await Promise.all(copies.map(() => charge.accept()));
				else
					await Promise.all(
						copies.map((_, i) => (i % 2 ? charge.check() : charge.accept())),
					);
				await charge.check();
				await charge.verifyCapture();
			},
		);
		test.each(["before", "after", "concurrent"] as const)(
			"cancel %s a receipt check leaves exactly one accounting outcome",
			async (timing) => {
				const h = merchant();
				const charge = await prompt(h, receipt());
				await charge.accept();
				if (timing === "before") await h.cancel(charge.id);
				if (timing === "concurrent") {
					const [cancellation, settlement] = await Promise.allSettled([
						h.cancel(charge.id),
						charge.check(),
					]);
					expect(settlement.status).toBe("fulfilled");
					if (cancellation.status === "rejected")
						expect((await h.intentOf(charge.id)).status).toBe("SUCCEEDED");
				} else await charge.check();
				if (timing === "after")
					await expect(h.cancel(charge.id)).rejects.toThrow();
				await charge.accept();
				await charge.check();
				const status = (await h.intentOf(charge.id)).status;
				if (status === "SUCCEEDED") await charge.verifyCapture();
				else {
					expect(status).toBe("CANCELED");
					await expectNoCapture(h, charge.id);
					expect(await charge.receipts()).toMatchObject([
						{ status: "NEEDS_REVIEW", provider_transaction_id: charge.receipt },
					]);
				}
			},
		);
		test.each(["first", "last", "concurrent"] as const)(
			"only a payment's latest prompt can be captured when its old success arrives %s",
			async (timing) => {
				const h = merchant();
				const original = await prompt(h, receipt());
				h.queryResults.set(original.reference, "1032");
				await original.check();
				expect((await h.intentOf(original.id)).status).toBe(
					"REQUIRES_CONFIRMATION",
				);
				await h.confirm(original.id);
				const currentReceipt = receipt();
				const reference = "ws_CO_" + currentReceipt;
				h.pushPlans.push({ kind: "accept", checkoutRequestId: reference });
				await h.runInitiations();
				const current = (await original.attempts()).at(-1)!;
				const body = stkCallbackBody(
					reference,
					0,
					original.phone,
					currentReceipt,
				);
				const checkout = h.callbackUrl();
				const latest = async () => {
					const response = await h.deliverStkCallback(body, checkout);
					expect(response.ok).toBe(true);
					await handleAttemptCheck(
						{ attempt_id: current.id, network: "mpesa" },
						h.deps,
					);
				};
				const late = async () => {
					h.queryResults.set(original.reference, "0");
					await original.accept();
					await original.check();
				};
				if (timing === "first") {
					await late();
					await latest();
				} else if (timing === "last") {
					await latest();
					await late();
				} else await Promise.all([late(), latest()]);
				await latest();
				await late();
				const receipts = await original.receipts();
				expect(receipts).toHaveLength(2);
				expect(receipts).toContainEqual(
					expect.objectContaining({
						provider_transaction_id: currentReceipt,
						status: "SETTLED",
					}),
				);
				expect(receipts).toContainEqual(
					expect.objectContaining({
						provider_transaction_id: original.receipt,
						status: "NEEDS_REVIEW",
					}),
				);
				expect((await h.intentOf(original.id)).amount_received).toBe(AMOUNT);
				expect(
					await h.db.select("ledger_entries", {
						source_type: "payment_intent",
						source_id: stripPrefix(original.id),
						account: "PROVIDER_CLEARING",
						currency: "KES",
						direction: "DEBIT",
					}),
				).toHaveLength(1);
				expect(await checkLedgerConservation(h.db.adapter)).toEqual([]);
			},
		);
	},
);

describe.skipIf(paybillUnavailable !== null)(
	"concurrent Paybill delivery",
	() => {
		const fixture = usePaybill();
		test("fifty concurrent redeliveries of a verified Paybill receipt pay the invoice once", async () => {
			const { invoice, settle, counts, kit } = fixture();
			const target = await invoice();
			const body = paybill("TKRAIL0001", target.number);
			await Promise.all(Array.from({ length: 50 }, () => settle(body)));
			expect(await counts()).toEqual({
				receipts: 1,
				paid: 1,
				intents: 1,
				transactions: 1,
				credits: 1,
			});
			expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
		}, 120000);
		test.each(["racing", "successive"] as const)(
			"two %s payments to the same invoice preserve both receipts and settle the invoice once",
			async (timing) => {
				const { invoice, settle, counts, kit } = fixture();
				const target = await invoice();
				const first = () => settle(paybill("TKRAIL0002", target.number));
				const second = () =>
					settle(paybill("TKRAIL0003", target.number, "100", "254712311111"));
				if (timing === "racing") await Promise.all([first(), second()]);
				else {
					await first();
					await second();
				}
				expect(await counts()).toMatchObject({ paid: 1, receipts: 2 });
				const { rows } = await kit.pool.query(
					"select status,amount::int,currency from payment_receipts order by status::text",
				);
				expect(rows).toEqual([
					{ status: "NEEDS_REVIEW", amount: 10000, currency: "KES" },
					{ status: "SETTLED", amount: 10000, currency: "KES" },
				]);
				expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
			},
		);
		test.each([
			["disallowed partial", "50"],
			["over", "150"],
			["unmatched", "100"],
		] as const)(
			"a transfer classified as %s leaves the invoice open for review",
			async (kind, amount) => {
				const { invoice, settle, kit, counts } = fixture();
				const target = await invoice();
				if (kind === "disallowed partial")
					await kit.pool.query(
						"update invoices set partial_payments='disallowed' where id=$1",
						[target.id],
					);
				const body = paybill(
					"TKRAIL0004",
					kind === "unmatched" ? "UNKNOWN" : target.number,
					amount,
				);
				const row = await settle(body);
				expect(row).toMatchObject({
					amount: Number(amount) * 100,
					currency: "KES",
					payment_intent_id: null,
				});
				expect(await counts()).toMatchObject({
					receipts: 1,
					paid: 0,
					intents: 0,
					credits: 0,
				});
				expect(await checkLedgerConservation(kit.adapter)).toEqual([]);
			},
		);
	},
);

describe.skipIf(refundUnavailable !== null)(
	"concurrent verified reversals",
	() => {
		const pay = darajaRefundFixture();
		test("thirty concurrent refunds each reverse only their own charge once", async () => {
			const sale = await pay(100);
			const charges = [{ intent: sale.intent, receipt: sale.receipt }];
			for (let i = 1; i < 30; i++)
				charges.push(await sale.purchase((i + 1) * 100));
			const refunds = await Promise.all(
				charges.map(async (charge) => {
					const { id } = await sale.billing.refunds.create(
						{ payment_intent_id: charge.intent.id },
						{ idempotencyKey: randomUUID() },
					);
					await sale.billing.refunds.process({ id });
					return { id, charge };
				}),
			);
			await Promise.all(refunds.map(({ id }) => sale.send(id)));
			expect(sale.calls).toHaveLength(charges.length);
			const deps = {
				context: sale.ctx,
				adapter: sale.ctx.adapter,
				internalAdapter: sale.ctx.internalAdapter,
				apiVersion: DEFAULT_VERSION,
			} as const;
			await Promise.all(
				refunds.map(async ({ id, charge }) => {
					const index = sale.calls.findIndex(
						(call) => call.TransactionID === charge.receipt,
					);
					expect(index).toBeGreaterThanOrEqual(0);
					expect(sale.calls[index]!.Amount * 100).toBe(charge.intent.amount);
					await handleRefundSend({ refund_id: id }, deps);
					expect((await sale.answer(id, true, index + 1)).status).toBe(
						"SUCCEEDED",
					);
				}),
			);
			expect(sale.calls).toHaveLength(30);
			const { rows } = await sale.database.pool.query(
				"select count(*)::int as total, sum(amount)::int as amount from refunds where status='SUCCEEDED' and currency='KES'",
			);
			expect(rows).toEqual([{ total: 30, amount: 46500 }]);
			expect(await checkLedgerConservation(sale.ctx.adapter)).toEqual([]);
		}, 180000);
	},
);
