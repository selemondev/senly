import { randomUUID } from "node:crypto";

import { createAppLogger } from "@senly/logger";
import {
	AuditActor,
	CollectionMethod,
	CreditNoteOutcome,
	Currency,
	LedgerDirection,
	PaymentIntentStatus,
	Price,
	Product,
	RefundStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runWithTransaction } from "@/core/context";
import {
	createCreditNote,
	voidCreditNote,
} from "@/core/credit-notes/credit-notes";
import { applyBalanceToInvoice, creditBalance } from "@/core/customer-balance";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { applySucceededPaymentToInvoice } from "@/core/invoices/settle-invoice";
import { buildLedgerBalances } from "@/core/ledger/balances";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import { postPaymentCapture } from "@/core/payments/capture";
import { postSettledRefund } from "@/core/payments/refund-ledger";
import { buildRevenueReport } from "@/core/reports/build";
import { REPORT_CSV_COLUMNS, reportCsv } from "@/core/reports/csv";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { SenlyOptions } from "@/core/types/init";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { KES_DARAJA } from "@/test-support/ledger-network";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";
import { partialFake } from "@/test-support/partial-fake";

const writer = { apiVersion: DEFAULT_VERSION };
const auditedWriter = {
	apiVersion: DEFAULT_VERSION,
	audit: { actor_type: AuditActor.API },
};
// SAFETY: payment capture reads only options.tax, which these invoices leave unset.
const captureContext: Pick<PaymentContext, "options" | "logger"> = {
	options: {} as SenlyOptions,
	logger: createAppLogger(),
};

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"whole-shilling rounding in the ledger on %s",
	(engine) => {
		let db: MigratedDatabase;
		let seq = 0;

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, schemaWithout([]));
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		const finalizeAutomatic = async (
			line: { amount: number; tax: number },
			extra?: { amount: number; description: string; priceId: string },
		) => {
			seq += 1;
			const customer = await db.internal.createCustomer({
				email: `rounding-${seq}-${randomUUID().slice(0, 8)}@example.com`,
				first_name: "Akinyi",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const draft = await db.internal.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
			});
			const invoiceId = stripPrefix(draft.id);
			const ops = getAdapterOperations(db.adapter);
			await ops.create("invoice_line_items", {
				currency: "KES",
				invoice_id: invoiceId,
				subscription_item_id: null,
				price_id: null,
				discount_id: null,
				description: "Seat",
				quantity: 1,
				unit_amount: line.amount,
				amount: line.amount,
				discount_amount: 0,
				tax_amount: line.tax,
				period_start: null,
				period_end: null,
				metadata: {},
			});
			if (extra) {
				await ops.create("invoice_line_items", {
					currency: "KES",
					invoice_id: invoiceId,
					subscription_item_id: null,
					price_id: extra.priceId,
					discount_id: null,
					description: extra.description,
					quantity: 1,
					unit_amount: extra.amount,
					amount: extra.amount,
					discount_amount: 0,
					tax_amount: 0,
					period_start: null,
					period_end: null,
					metadata: {},
				});
			}
			const subtotal = line.amount + (extra?.amount ?? 0);
			const total = subtotal + line.tax;
			await ops.update("invoices", [{ field: "id", value: invoiceId }], {
				subtotal,
				tax: line.tax,
				total,
				amount_due: total,
			});
			await db.internal.finalizeInvoice(invoiceId);
			return { customerId: stripPrefix(customer.id), invoiceId };
		};

		const invoiceNet = async (invoiceId: string) => {
			const ops = getAdapterOperations(db.adapter);
			const [notes, movements, intents] = await Promise.all([
				ops.findAll("credit_notes", [
					{ field: "invoice_id", value: invoiceId },
				]),
				ops.findAll("customer_balance_transactions", [
					{ field: "invoice_id", value: invoiceId },
				]),
				ops.findAll("payment_intents", [
					{ field: "invoice_id", value: invoiceId },
				]),
			]);
			const refunds =
				intents.length === 0
					? []
					: await ops.findAll("refunds", [
							{
								field: "payment_intent_id",
								value: intents.map((intent) => intent.id),
								operator: "in",
							},
						]);
			const net = await netByAccount([
				invoiceId,
				...notes.flatMap((note) => [note.id, `${note.id}:void`]),
				...movements.map((movement) => movement.id),
				...refunds.map((refund) => refund.id),
			]);
			return {
				REVENUE: net.REVENUE ?? 0,
				ROUNDING_DIFFERENCES: net.ROUNDING_DIFFERENCES ?? 0,
			};
		};

		const payInFull = async (customerId: string, invoiceId: string) => {
			const invoice = await db.internal.findInvoiceById(invoiceId);
			if (!invoice) throw new Error("invoice missing");
			const intent = await db.internal.createPaymentIntent({
				amount: invoice.amount_due,
				currency: Currency.KES,
				phone_number: "+254700000000",
				customer_id: customerId,
				provider: "DARAJA",
				invoice_id: invoiceId,
			});
			await runWithTransaction(
				db.adapter,
				async () => {
					const succeeded =
						await db.internal.updatePaymentIntentStatusIfCurrent(
							intent.id,
							[PaymentIntentStatus.REQUIRES_CONFIRMATION],
							{
								status: PaymentIntentStatus.SUCCEEDED,
								completed_at: new Date(),
							},
						);
					if (!succeeded) throw new Error("intent did not succeed");
					await postPaymentCapture(
						db.adapter,
						db.internal,
						captureContext,
						intent,
					);
					await applySucceededPaymentToInvoice(db.internal, succeeded, {
						apiVersion: DEFAULT_VERSION,
						requestId: "test",
						refundUnapplied: true,
					});
				},
				{ requireTransaction: true },
			);
			return intent;
		};

		const refundInFull = async (
			customerId: string,
			intent: { id: string; amount: number },
		) => {
			const created = await db.internal.createRefund({
				payment_intent_id: intent.id,
				customer_id: customerId,
				amount: intent.amount,
				currency: Currency.KES,
				provider: "DARAJA",
			});
			await db.internal.updateRefundStatusIfCurrent(
				created.id,
				[RefundStatus.PENDING],
				{ status: RefundStatus.PROCESSING },
			);
			await runWithTransaction(
				db.adapter,
				async () => {
					await db.internal.updateRefundStatusIfCurrent(
						created.id,
						[RefundStatus.PROCESSING],
						{ status: RefundStatus.SUCCEEDED, succeeded_at: new Date() },
					);
					await postSettledRefund(
						db.adapter,
						db.internal,
						{ ...created, ...KES_DARAJA },
						0,
					);
				},
				{ requireTransaction: true },
			);
		};

		const ROUND_UP = { amount: 1_000, tax: 160 };
		const ROUND_DOWN = { amount: 1_500, tax: 240 };

		it.each([
			["rounds up", ROUND_UP],
			["rounds down", ROUND_DOWN],
		])(
			"a full credit note on an invoice that %s leaves its REVENUE and ROUNDING_DIFFERENCES at 0",
			async (_, line) => {
				const { invoiceId } = await finalizeAutomatic(line);
				const invoice = await db.internal.findInvoiceById(invoiceId);
				await createCreditNote(
					db.internal,
					db.adapter,
					{
						invoice_id: addPrefix("invoices", invoiceId),
						amount: invoice!.total,
						outcome: CreditNoteOutcome.REDUCE_AMOUNT_DUE,
					},
					auditedWriter,
				);

				expect(await invoiceNet(invoiceId)).toEqual({
					REVENUE: 0,
					ROUNDING_DIFFERENCES: 0,
				});
				expect(await checkLedgerConservation(db.adapter)).toEqual([]);
			},
		);

		it.each([
			["rounds up", ROUND_UP],
			["rounds down", ROUND_DOWN],
		])(
			"a full refund of an invoice that %s leaves its REVENUE and ROUNDING_DIFFERENCES at 0",
			async (_, line) => {
				const { customerId, invoiceId } = await finalizeAutomatic(line);
				const intent = await payInFull(customerId, invoiceId);
				await refundInFull(customerId, intent);

				expect(await invoiceNet(invoiceId)).toEqual({
					REVENUE: 0,
					ROUNDING_DIFFERENCES: 0,
				});
				expect(await checkLedgerConservation(db.adapter)).toEqual([]);
			},
		);

		it("books the rounding back when the credit note that returned it is voided", async () => {
			const { customerId, invoiceId } = await finalizeAutomatic(ROUND_UP);
			await creditBalance(
				db.internal,
				db.adapter,
				{
					currency: "KES",
					customerId,
					type: "ADJUSTMENT",
					amount: 1_200,
					idempotencyKey: `grant-${randomUUID()}`,
				},
				writer,
			);
			await applyBalanceToInvoice(
				db.internal,
				db.adapter,
				{ invoiceId, onPaymentInProgress: "throw" },
				writer,
			);
			const note = await createCreditNote(
				db.internal,
				db.adapter,
				{
					invoice_id: addPrefix("invoices", invoiceId),
					amount: 1_200,
					outcome: CreditNoteOutcome.CUSTOMER_BALANCE,
				},
				auditedWriter,
			);
			expect(await invoiceNet(invoiceId)).toEqual({
				REVENUE: 0,
				ROUNDING_DIFFERENCES: 0,
			});

			await voidCreditNote(
				db.internal,
				db.adapter,
				addPrefix("credit_notes", note.creditNote.id),
				auditedWriter,
			);

			expect(await invoiceNet(invoiceId)).toEqual({
				REVENUE: 1_000,
				ROUNDING_DIFFERENCES: 40,
			});
			expect(await checkLedgerConservation(db.adapter)).toEqual([]);
		});

		it("returns the whole rounding on void when the unpaid remainder is smaller than it", async () => {
			const { invoiceId } = await finalizeAutomatic(ROUND_UP);
			await createCreditNote(
				db.internal,
				db.adapter,
				{
					invoice_id: addPrefix("invoices", invoiceId),
					amount: 1_180,
					outcome: CreditNoteOutcome.REDUCE_AMOUNT_DUE,
				},
				{
					...auditedWriter,
					paymentRegistry: partialFake<PaymentContext["paymentRegistry"]>({
						router: () => ({ amountRules: () => ({ step: 1 }) }),
					}),
				},
			);
			await db.internal.voidInvoice(invoiceId);

			expect(await invoiceNet(invoiceId)).toEqual({
				REVENUE: 0,
				ROUNDING_DIFFERENCES: 0,
			});
			expect(await checkLedgerConservation(db.adapter)).toEqual([]);
		});

		it("never books a priced line to ROUNDING_DIFFERENCES, even one described Rounding", async () => {
			const product = await db.internal.createProduct(
				productCreateRequestSchema.parse({
					name: `Rounding product ${randomUUID()}`,
					type: Product.SERVICE,
				}),
			);
			const price = await db.internal.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 30,
					currency: Currency.KES,
					type: Price.ONE_TIME,
				}),
			);
			const { invoiceId } = await finalizeAutomatic(ROUND_UP, {
				amount: 30,
				description: "Rounding",
				priceId: stripPrefix(price.id),
			});

			expect(await invoiceLegs(invoiceId)).toEqual([
				{ account: "CUSTOMER_RECEIVABLE", direction: "DEBIT", amount: 1_040 },
				{ account: "REVENUE", direction: "CREDIT", amount: 1_030 },
				{ account: "ROUNDING_DIFFERENCES", direction: "CREDIT", amount: 10 },
			]);
		});

		const netByAccount = async (sourceIds: string[]) => {
			const net: Record<string, number> = {};
			for (const entry of await getAdapterOperations(db.adapter).findAll(
				"ledger_entries",
				[{ field: "source_id", value: sourceIds, operator: "in" }],
			)) {
				const amount = Number(entry.amount);
				net[entry.account] =
					(net[entry.account] ?? 0) +
					(entry.direction === LedgerDirection.CREDIT ? amount : -amount);
			}
			return net;
		};

		const invoiceLegs = async (invoiceId: string) =>
			(
				await getAdapterOperations(db.adapter).findAll("ledger_entries", [
					{ field: "source_type", value: "invoice" },
					{ field: "source_id", value: invoiceId },
				])
			)
				.map((entry) => ({
					account: entry.account,
					direction: entry.direction,
					amount: Number(entry.amount),
				}))
				.sort((a, b) => a.account.localeCompare(b.account));

		it("books KES 10.00 at 16% VAT as 10.00 revenue, 1.60 VAT and a 0.40 rounding credit, and the reports show it", async () => {
			const now = new Date();
			const range = {
				start: Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) / 1000,
				end: Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1) / 1000,
			};
			const reports = async () => ({
				revenue: await buildRevenueReport(
					db.adapter,
					{ ...range, interval: "month" },
					range.end,
				),
				rounding: (
					await buildLedgerBalances(db.adapter, {
						created_gte: range.start,
						created_lt: range.end,
					})
				).data.find((entry) => entry.account === "ROUNDING_DIFFERENCES"),
			});
			const before = await reports();
			const { customerId, invoiceId } = await finalizeAutomatic({
				amount: 1_000,
				tax: 160,
			});

			expect(await invoiceLegs(invoiceId)).toEqual([
				{ account: "CUSTOMER_RECEIVABLE", direction: "DEBIT", amount: 1_040 },
				{ account: "REVENUE", direction: "CREDIT", amount: 1_000 },
				{ account: "ROUNDING_DIFFERENCES", direction: "CREDIT", amount: 40 },
			]);

			const granted = await creditBalance(
				db.internal,
				db.adapter,
				{
					currency: "KES",
					customerId,
					type: "ADJUSTMENT",
					amount: 1_200,
					idempotencyKey: `grant-${randomUUID()}`,
				},
				writer,
			);
			expect(granted.created).toBe(true);
			const applied = await applyBalanceToInvoice(
				db.internal,
				db.adapter,
				{ invoiceId, onPaymentInProgress: "throw" },
				writer,
			);
			expect(applied.applied).toBe(1_200);

			const movements = await getAdapterOperations(db.adapter).findAll(
				"customer_balance_transactions",
				[{ field: "invoice_id", value: invoiceId }],
			);
			expect(
				await netByAccount([
					invoiceId,
					...movements.map((movement) => movement.id),
				]),
			).toEqual({
				CUSTOMER_RECEIVABLE: 0,
				REVENUE: 1_000,
				VAT_PAYABLE: 160,
				ROUNDING_DIFFERENCES: 40,
				CUSTOMER_BALANCE: -1_200,
			});
			expect(await checkLedgerConservation(db.adapter)).toEqual([]);

			const after = await reports();
			const afterKes = after.revenue.data.filter(
				(period) => period.currency === "KES",
			);
			expect(afterKes).toHaveLength(1);
			const beforeRounding = before.revenue.data[0]?.rounding_differences ?? 0;
			expect(afterKes[0]!.rounding_differences).toBe(beforeRounding + 40);
			expect(
				reportCsv(REPORT_CSV_COLUMNS.revenue, after.revenue.data).split(
					"\r\n",
				)[0],
			).toContain("rounding_differences");
			expect(after.rounding).toEqual({
				account: "ROUNDING_DIFFERENCES",
				currency: "KES",
				debit: before.rounding?.debit ?? 0,
				credit: (before.rounding?.credit ?? 0) + 40,
				net: (before.rounding?.net ?? 0) + 40,
			});
		});

		it("debits ROUNDING_DIFFERENCES 0.40 for an invoice that rounds down by 0.40", async () => {
			const { invoiceId } = await finalizeAutomatic({
				amount: 1_500,
				tax: 240,
			});

			expect(await invoiceLegs(invoiceId)).toEqual([
				{ account: "CUSTOMER_RECEIVABLE", direction: "DEBIT", amount: 1_460 },
				{ account: "REVENUE", direction: "CREDIT", amount: 1_500 },
				{ account: "ROUNDING_DIFFERENCES", direction: "DEBIT", amount: 40 },
			]);
			expect(await checkLedgerConservation(db.adapter)).toEqual([]);
		});

		it("posts an invoice already in whole shillings with no rounding leg", async () => {
			const { invoiceId } = await finalizeAutomatic({
				amount: 2_500,
				tax: 400,
			});

			expect(await invoiceLegs(invoiceId)).toEqual([
				{ account: "CUSTOMER_RECEIVABLE", direction: "DEBIT", amount: 2_500 },
				{ account: "REVENUE", direction: "CREDIT", amount: 2_500 },
			]);
			expect(await checkLedgerConservation(db.adapter)).toEqual([]);
		});

		it("reverses the rounding when an unpaid rounded invoice is voided", async () => {
			const { invoiceId } = await finalizeAutomatic({
				amount: 1_000,
				tax: 160,
			});
			await db.internal.voidInvoice(invoiceId);

			expect(await netByAccount([invoiceId])).toEqual({
				CUSTOMER_RECEIVABLE: 0,
				REVENUE: 0,
				ROUNDING_DIFFERENCES: 0,
			});
			expect(await checkLedgerConservation(db.adapter)).toEqual([]);
		});
	},
);
