import {
	AuditActor,
	CollectionMethod,
	CreditNoteOutcome,
	CreditNoteReason,
	Currency,
	EventsEnum,
	LedgerAccount,
	LedgerDirection,
	PaymentIntentStatus,
	Price,
	Product,
	TaxBehavior,
	Transaction,
	TransactionStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { resolveCreditNoteAmounts } from "@/core/credit-notes/credit-note-amounts";
import { createCreditNote } from "@/core/credit-notes/credit-notes";
import {
	BALANCE_FUNDING_INTENT_KIND,
	creditBalance,
	debitBalance,
} from "@/core/customer-balance";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import {
	BALANCE_SPENT_REVIEW_REASON,
	recordExternalReversal,
} from "@/core/payments/external-reversal";
import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

type Json = string | number | boolean | null | Json[] | JsonObject;
type JsonObject = { [key: string]: Json };

const unavailable = testClockUnavailable();

const writer = {
	apiVersion: "2026-11-26",
	requestId: "step3-test",
	audit: { actor_type: AuditActor.API },
};

describe.skipIf(unavailable !== null)(
	"credit note VAT cap, duplicate line rejection, and external reversal guards (real PostgreSQL)",
	() => {
		let app: TestClockApp;
		let seq = 0;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const post = async <T>(path: string, body: JsonObject): Promise<T> => {
			const res = await app.request<T>("POST", path, body);
			expect([200, 201], JSON.stringify(res.json)).toContain(res.status);
			return res.json;
		};

		const createCustomer = async () => {
			seq += 1;
			const phone = `254715${String(100_000 + seq).slice(-6)}`;
			const clock = await app.clock(
				`step3-${seq}`,
				new Date("2030-05-01T00:00:00.000Z"),
			);
			const customer = await app.customer(clock.id, phone);
			return { clock, customer, phone };
		};

		const createOneTimePrice = async (
			unitAmount: number,
			tax: number,
			taxBehavior: TaxBehavior = TaxBehavior.EXCLUSIVE,
		) => {
			seq += 1;
			const product = await post<{ id: string }>("/products", {
				name: `Item ${seq}`,
				type: Product.SERVICE,
				tax,
			});
			return post<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: unitAmount,
				currency: Currency.KES,
				type: Price.ONE_TIME,
				tax_behavior: taxBehavior,
			});
		};

		const payInvoicePart = async (
			invoiceId: string,
			customerId: string,
			phone: string,
			amount: number,
			expectedTotalPaid: number,
		) => {
			const pi = await post<{ id: string }>("/payment_intents", {
				customer_id: customerId,
				invoice_id: invoiceId,
				amount,
				currency: Currency.KES,
				phone_number: `+${phone}`,
			});
			await post(`/payment_intents/${pi.id}/confirm`, {});
			await app.waitFor(
				async () =>
					(
						await app.request<{ amount_paid: number; status: string }>(
							"GET",
							`/invoices/${invoiceId}`,
						)
					).json,
				(inv) => inv.amount_paid >= expectedTotalPaid,
			);
			return pi;
		};

		const vatPayableBalance = async (): Promise<number> => {
			const { rows } = await app.database.pool.query<{ net: string }>(
				`select coalesce(sum(case when direction = $1 then amount else -amount end), 0)::text as net
				 from ledger_entries where account = $2`,
				[LedgerDirection.CREDIT, LedgerAccount.VAT_PAYABLE],
			);
			return Number(rows[0]?.net ?? 0);
		};

		it("caps CUSTOMER_BALANCE credit note VAT after a direct refund on a cash-VAT mixed taxable/exempt invoice so VAT_PAYABLE never goes negative", async () => {
			const cashAdapter = createInternalAdapter(app.database.adapter, {
				vatBasis: "cash",
			});
			const { customer, phone } = await createCustomer();
			const taxablePrice = await createOneTimePrice(10_000, 16);
			const exemptPrice = await createOneTimePrice(10_000, 0);
			const draft = await cashAdapter.createInvoice({
				customer_id: customer.id,
				currency: Currency.KES,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				auto_advance: false,
			});
			const taxableLine = await cashAdapter.createInvoiceItem({
				invoice_id: draft.id,
				price_id: taxablePrice.id,
				description: "Taxable item",
				unit_amount: 10_000,
				currency: Currency.KES,
				quantity: 1,
			});
			await cashAdapter.createInvoiceItem({
				invoice_id: draft.id,
				price_id: exemptPrice.id,
				description: "Exempt item",
				unit_amount: 10_000,
				currency: Currency.KES,
				quantity: 1,
			});
			const finalized = await cashAdapter.finalizeInvoice(
				stripPrefix(draft.id),
			);
			expect(finalized?.total).toBe(21_600);
			expect(finalized?.tax).toBe(1_600);

			const pi = await payInvoicePart(
				finalized!.id,
				customer.id,
				phone,
				21_600,
				21_600,
			);

			await recordExternalReversal(
				cashAdapter,
				app.database.adapter,
				{
					paymentIntentId: pi.id,
					providerReference: `REV_MIXED_${seq}`,
					amount: 10_000,
				},
				writer,
			);

			const { creditNote: cn } = await createCreditNote(
				cashAdapter,
				app.database.adapter,
				{
					invoice_id: finalized!.id,
					outcome: CreditNoteOutcome.CUSTOMER_BALANCE,
					reason: CreditNoteReason.ORDER_CHANGE,
					lines: [{ invoice_item_id: taxableLine.id, amount: 11_600 }],
				},
				writer,
			);
			expect(cn.amount).toBe(11_600);
			expect(cn.tax).toBe(859);
			expect(await vatPayableBalance()).toBeGreaterThanOrEqual(0);
			expect(await checkLedgerConservation(app.database.adapter)).toEqual([]);
		});

		it("caps CUSTOMER_BALANCE credit note VAT after multiple rounding-boundary direct reversals", async () => {
			const { customer, phone } = await createCustomer();
			const taxedPrice = await createOneTimePrice(
				300,
				16,
				TaxBehavior.INCLUSIVE,
			);
			const draft = await post<{ id: string }>("/invoices", {
				customer_id: customer.id,
				currency: Currency.KES,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				auto_advance: false,
			});
			await app.database.pool.query(
				"update invoices set vat_basis = 'cash' where id = $1",
				[stripPrefix(draft.id)],
			);
			await post("/invoice_line_items", {
				invoice_id: draft.id,
				price_id: taxedPrice.id,
				description: "Small taxed item",
				unit_amount: 300,
				currency: Currency.KES,
				quantity: 1,
			});
			const finalized = await post<{ id: string; total: number; tax: number }>(
				`/invoices/${draft.id}/finalize`,
				{},
			);
			expect(finalized.total).toBe(300);
			expect(finalized.tax).toBe(41);

			const pi = await payInvoicePart(
				finalized.id,
				customer.id,
				phone,
				300,
				300,
			);
			for (let i = 0; i < 3; i += 1) {
				await recordExternalReversal(
					app.database.internalAdapter,
					app.database.adapter,
					{
						paymentIntentId: pi.id,
						providerReference: `REV_RND_${seq}_${i}`,
						amount: 50,
					},
					writer,
				);
			}
			await post("/credit_notes", {
				invoice_id: finalized.id,
				outcome: CreditNoteOutcome.CUSTOMER_BALANCE,
				reason: CreditNoteReason.ORDER_CHANGE,
				amount: 150,
			});

			expect(await vatPayableBalance()).toBeGreaterThanOrEqual(0);
			expect(await checkLedgerConservation(app.database.adapter)).toEqual([]);
		});

		it("rejects duplicate invoice_item_id entries in POST /credit_notes and resolveCreditNoteAmounts", async () => {
			const { customer, phone } = await createCustomer();
			const draft = await post<{ id: string }>("/invoices", {
				customer_id: customer.id,
				currency: Currency.KES,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				auto_advance: false,
			});
			await app.database.pool.query(
				"update invoices set vat_basis = 'cash' where id = $1",
				[stripPrefix(draft.id)],
			);
			const line = await post<{ id: string }>("/invoice_line_items", {
				invoice_id: draft.id,
				currency: Currency.KES,
				description: "Single line",
				unit_amount: 10_000,
				quantity: 1,
			});
			const finalized = await post<{ id: string; total: number }>(
				`/invoices/${draft.id}/finalize`,
				{},
			);
			await payInvoicePart(
				finalized.id,
				customer.id,
				phone,
				finalized.total,
				finalized.total,
			);

			const dupRes = await app.request<{ error?: { code?: string } }>(
				"POST",
				"/credit_notes",
				{
					invoice_id: finalized.id,
					outcome: CreditNoteOutcome.CUSTOMER_BALANCE,
					reason: CreditNoteReason.ORDER_CHANGE,
					lines: [
						{ invoice_item_id: line.id, amount: 4_000 },
						{ invoice_item_id: line.id, amount: 4_000 },
					],
				},
			);
			expect(dupRes.status).toBe(400);
			expect(dupRes.json.error?.code).toBe("VALIDATION_ERROR");

			expect(() =>
				resolveCreditNoteAmounts({
					invoice: {
						total: 10_000,
						tax: 0,
						lines: [
							{
								id: line.id,
								description: "Single line",
								amount: 10_000,
								tax_amount: 0,
								discount_amount: 0,
							},
						],
					},
					prior: [],
					request: {
						lines: [
							{ invoice_item_id: line.id, amount: 4_000 },
							{ invoice_item_id: line.id, amount: 4_000 },
						],
					},
				}),
			).toThrow(/appears more than once/);
		});

		it("flags spent balance-funding external reversal for operator review and emits REFUND_REVIEW_REQUIRED", async () => {
			const { customer } = await createCustomer();
			const topUp = await app.database.internalAdapter.createPaymentIntent({
				amount: 10_000,
				currency: Currency.KES,
				customer_id: customer.id,
				provider: "DARAJA",
				metadata: { kind: BALANCE_FUNDING_INTENT_KIND },
			});
			await app.database.internalAdapter.updatePaymentIntentStatusIfCurrent(
				topUp.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{
					status: PaymentIntentStatus.SUCCEEDED,
					provider_transaction_id: `TOPUP_${seq}`,
					completed_at: new Date("2030-05-01T00:00:00.000Z"),
				},
			);
			await app.database.internalAdapter.createTransaction({
				currency: Currency.KES,
				customer_id: customer.id,
				payment_intent_id: topUp.id,
				amount: 10_000,
				type: Transaction.PAYMENT,
				status: TransactionStatus.COMPLETED,
				provider: "DARAJA",
				provider_reference: `TOPUP_REF_${seq}`,
			});
			await creditBalance(
				app.database.internalAdapter,
				app.database.adapter,
				{
					customerId: customer.id,
					type: "PAYMENT_RECEIPT",
					amount: 10_000,
					currency: Currency.KES,
					paymentIntentId: topUp.id,
					fundedByProvider: { provider: "DARAJA", network: "mpesa:ke" },
					idempotencyKey: `topup:${topUp.id}`,
				},
				writer,
			);
			await debitBalance(
				app.database.internalAdapter,
				app.database.adapter,
				{
					customerId: customer.id,
					type: "ADJUSTMENT",
					amount: 7_000,
					currency: Currency.KES,
					idempotencyKey: `spend:${topUp.id}`,
				},
				writer,
			);

			const reversal = await recordExternalReversal(
				app.database.internalAdapter,
				app.database.adapter,
				{
					paymentIntentId: topUp.id,
					providerReference: `REV_BAL_${seq}`,
				},
				writer,
			);

			expect(reversal.refund.review_reason).toBe(BALANCE_SPENT_REVIEW_REASON);
			expect(reversal.refund.review_required_at).not.toBeNull();
			expect(reversal.events.map((event) => event.type)).toContain(
				EventsEnum.REFUND_REVIEW_REQUIRED,
			);
		});

		it("serializes concurrent createCreditNote and recordExternalReversal on a 2-PI invoice without exceeding paid total", async () => {
			const { customer, phone } = await createCustomer();
			const draft = await post<{ id: string }>("/invoices", {
				customer_id: customer.id,
				currency: Currency.KES,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				auto_advance: false,
			});
			await app.database.pool.query(
				"update invoices set vat_basis = 'cash' where id = $1",
				[stripPrefix(draft.id)],
			);
			await post("/invoice_line_items", {
				invoice_id: draft.id,
				currency: Currency.KES,
				description: "Two-part invoice",
				unit_amount: 10_000,
				quantity: 1,
			});
			const finalized = await post<{ id: string; total: number }>(
				`/invoices/${draft.id}/finalize`,
				{},
			);
			await payInvoicePart(finalized.id, customer.id, phone, 5_000, 5_000);
			const pi2 = await payInvoicePart(
				finalized.id,
				customer.id,
				phone,
				5_000,
				10_000,
			);

			const [cnResult, revResult] = await Promise.allSettled([
				createCreditNote(
					app.database.internalAdapter,
					app.database.adapter,
					{
						invoice_id: finalized.id,
						outcome: CreditNoteOutcome.CUSTOMER_BALANCE,
						reason: CreditNoteReason.ORDER_CHANGE,
						amount: 7_000,
					},
					writer,
				),
				recordExternalReversal(
					app.database.internalAdapter,
					app.database.adapter,
					{
						paymentIntentId: pi2.id,
						providerReference: `REV_CONC_${seq}`,
						amount: 5_000,
					},
					writer,
				),
			]);

			const cnAmount =
				cnResult.status === "fulfilled" ? cnResult.value.creditNote.amount : 0;
			const revAmount =
				revResult.status === "fulfilled" ? revResult.value.refund.amount : 0;
			expect(cnAmount + revAmount).toBeLessThanOrEqual(10_000);
			expect(cnAmount + revAmount).toBeGreaterThan(0);
			expect(await checkLedgerConservation(app.database.adapter)).toEqual([]);
		});

		it("blocks external reversal after partially paid OPEN invoice was voided back to customer balance", async () => {
			const { customer, phone } = await createCustomer();
			const draft = await post<{ id: string }>("/invoices", {
				customer_id: customer.id,
				currency: Currency.KES,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				auto_advance: false,
			});
			await app.database.pool.query(
				"update invoices set vat_basis = 'cash' where id = $1",
				[stripPrefix(draft.id)],
			);
			await post("/invoice_line_items", {
				invoice_id: draft.id,
				currency: Currency.KES,
				description: "Partially paid voided invoice",
				unit_amount: 10_000,
				quantity: 1,
			});
			const finalized = await post<{ id: string; total: number }>(
				`/invoices/${draft.id}/finalize`,
				{},
			);
			const pi = await payInvoicePart(
				finalized.id,
				customer.id,
				phone,
				5_000,
				5_000,
			);
			await post(`/invoices/${finalized.id}/void`, {});

			const errCode = await recordExternalReversal(
				app.database.internalAdapter,
				app.database.adapter,
				{
					paymentIntentId: pi.id,
					providerReference: `REV_VOID_${seq}`,
				},
				writer,
			).then(
				() => null,
				(error: { errorCode?: string }) => error.errorCode,
			);
			expect(errCode).toBe("REFUND_AMOUNT_EXCEEDS_PAYMENT");
			expect(await checkLedgerConservation(app.database.adapter)).toEqual([]);
		});
	},
);
