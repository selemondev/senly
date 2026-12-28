import { randomUUID } from "node:crypto";

import type { PublicLogger } from "@senly/logger";
import { evm } from "@senly/provider/evm";
import {
	CollectionMethod,
	Currency,
	LedgerAccount,
	LedgerDirection,
	PaymentIntentStatus,
	Transaction,
	TransactionStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runWithTransaction } from "@/core/context";
import { creditBalance } from "@/core/customer-balance";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import {
	assertInvariants,
	type InvoiceRow,
	type LedgerLeg,
	vatBasisStamped,
	vatConservationAccrual,
	vatConservationCash,
} from "@/core/invariants";
import { applySucceededPaymentToInvoice } from "@/core/invoices/settle-invoice";
import {
	readLedgerBalances,
	readVatTotalsByCurrencyAndBasis,
} from "@/core/ledger";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import {
	postPaymentCapture,
	postRefundableCapture,
} from "@/core/payments/capture";
import type { SenlyOptions } from "@/core/types/init";
import { KES_MPESA } from "@/test-support/ledger-network";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";

const silentLogger: PublicLogger = {
	set: () => {},
	info: () => {},
	warn: () => {},
	logWarning: () => {},
	error: () => {},
	flush: async () => {},
};

const captureContext = {
	// SAFETY: payment capture reads only options.tax.
	options: {} as SenlyOptions,
	logger: silentLogger,
};

const readVatSnapshot = async (db: MigratedDatabase) => {
	const ops = getAdapterOperations(db.adapter);
	const [entries, invoices, intents] = await Promise.all([
		ops.findAll("ledger_entries"),
		ops.findAll("invoices"),
		ops.findAll("payment_intents"),
	]);
	const intentInvoice = new Map(
		intents.flatMap((intent) =>
			intent.invoice_id
				? [[String(intent.id), String(intent.invoice_id)] as const]
				: [],
		),
	);
	const invoiceBasis = new Map(
		invoices.map((invoice) => [String(invoice.id), invoice.vat_basis ?? null]),
	);
	const ledgerLegs: LedgerLeg[] = entries.map((row) => {
		const sourceType = String(row.source_type);
		const sourceId = String(row.source_id);
		const invoiceId =
			sourceType === "payment_intent"
				? (intentInvoice.get(sourceId) ?? null)
				: sourceType === "invoice" ||
					  sourceType === "invoice_tax_point" ||
					  sourceType === "invoice_void" ||
					  sourceType === "vat_bad_debt_relief"
					? sourceId
					: null;
		const stamped = invoiceId ? invoiceBasis.get(invoiceId) : null;
		return {
			entryGroupId: String(row.entry_group_id),
			account: String(row.account),
			direction: row.direction === LedgerDirection.DEBIT ? "DEBIT" : "CREDIT",
			amount: Number(row.amount),
			currency: String(row.currency),
			sourceType,
			sourceId,
			provider: row.provider ?? null,
			invoiceId,
			vatBasis: stamped === "cash" || stamped === "accrual" ? stamped : "cash",
		};
	});
	const invoiceRows: InvoiceRow[] = invoices.map((row) => ({
		id: String(row.id),
		subtotal: Number(row.subtotal),
		tax: Number(row.tax),
		discount: Number(row.discount),
		total: Number(row.total),
		amountPaid: Number(row.amount_paid),
		amountCredited: Number(row.amount_credited ?? 0),
		taxCredited: Number(row.tax_credited ?? 0),
		amountDue: Number(row.amount_due),
		status: String(row.status),
		currency: String(row.currency),
		finalizedAt: row.finalized_at ?? null,
		vatBasis: row.vat_basis ?? null,
	}));
	return { ledgerLegs, invoices: invoiceRows };
};

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"invoice vat_basis and per-currency VAT on %s",
	(engine) => {
		let db: MigratedDatabase;

		beforeAll(async () => {
			const registry = createTestPaymentRegistry();
			db = await startMigratedDatabase(engine, schemaWithout([]), {
				paymentRegistry: () => ({
					catalog: [...registry.catalog, evm().catalog()],
					configured: registry.configured,
					router: () => registry.router(),
					timing: (provider, clock) => registry.timing(provider, clock),
				}),
			});
		}, 300_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		let customerSeq = 0;
		const seedCustomer = (suffix: string) => {
			customerSeq += 1;
			return db.internal.createCustomer({
				email: `vat-${suffix}-${randomUUID().slice(0, 8)}@example.com`,
				first_name: "Achieng",
				phone_number: `+2547002${String(customerSeq).padStart(5, "0")}`,
			});
		};

		it("stamps vat_basis = 'cash' on finalization, keeps drafts NULL, posts identical KES 1,500 VAT legs, and passes all three invariants", async () => {
			const customer = await seedCustomer("pro");
			const draft = await db.internal.createInvoice({
				currency: Currency.KES,
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			const untouchedDraft = await db.internal.createInvoice({
				currency: Currency.KES,
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});

			const readBasis = async (invoiceId: string) =>
				(await db.select("invoices", { id: stripPrefix(invoiceId) }))[0]
					?.vat_basis ?? null;

			expect(await readBasis(draft.id)).toBeNull();
			expect(await readBasis(untouchedDraft.id)).toBeNull();

			await db.internal.createInvoiceItem({
				invoice_id: draft.id,
				description: "Pro plan",
				quantity: 1,
				unit_amount: 129_310,
				currency: Currency.KES,
			});
			await db.update(
				"invoice_line_items",
				{ tax_amount: 20_690 },
				{ invoice_id: stripPrefix(draft.id) },
			);
			await db.update(
				"invoices",
				{ tax: 20_690, total: 150_000, amount_due: 150_000 },
				{ id: stripPrefix(draft.id) },
			);

			const open = await db.internal.finalizeInvoice(draft.id);
			expect(open).not.toBeNull();
			expect(await readBasis(draft.id)).toBe("cash");
			expect(await readBasis(untouchedDraft.id)).toBeNull();

			const intent = await db.internal.createPaymentIntent({
				amount: 150_000,
				currency: Currency.KES,
				phone_number: "+254700200001",
				customer_id: customer.id,
				provider: "daraja",
				invoice_id: open!.id,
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
								provider_transaction_id: `MPESA_${randomUUID().slice(0, 8)}`,
								completed_at: new Date(),
							},
						);
					await postPaymentCapture(
						db.adapter,
						db.internal,
						captureContext,
						succeeded!,
					);
					await applySucceededPaymentToInvoice(db.internal, succeeded!, {
						apiVersion: "2026-11-26",
						requestId: `req_${randomUUID().slice(0, 8)}`,
						refundUnapplied: true,
					});
				},
				{ requireTransaction: true },
			);

			expect(await readBasis(draft.id)).toBe("cash");

			const captureLegs = (
				await db.select("ledger_entries", {
					source_type: "payment_intent",
					source_id: stripPrefix(intent.id),
				})
			)
				.map((row) => ({
					account: String(row.account),
					direction: String(row.direction),
					amount: Number(row.amount),
					currency: String(row.currency),
				}))
				.toSorted((a, b) => a.account.localeCompare(b.account));

			expect(captureLegs).toEqual([
				{
					account: LedgerAccount.CUSTOMER_RECEIVABLE,
					direction: LedgerDirection.CREDIT,
					amount: 129_310,
					currency: "KES",
				},
				{
					account: LedgerAccount.PROVIDER_CLEARING,
					direction: LedgerDirection.DEBIT,
					amount: 150_000,
					currency: "KES",
				},
				{
					account: LedgerAccount.VAT_PAYABLE,
					direction: LedgerDirection.CREDIT,
					amount: 20_690,
					currency: "KES",
				},
			]);

			const vatBalances = (await readLedgerBalances(db.adapter)).filter(
				(row) => row.account === LedgerAccount.VAT_PAYABLE,
			);
			expect(vatBalances).toEqual([
				{
					account: LedgerAccount.VAT_PAYABLE,
					currency: "KES",
					debit: 0,
					credit: 20_690,
				},
			]);
			expect(await readVatTotalsByCurrencyAndBasis(db.adapter)).toEqual([
				{
					currency: "KES",
					basis: "cash",
					credited: 20_690,
					debited: 0,
					balance: 20_690,
				},
			]);

			const snapshot = await readVatSnapshot(db);
			assertInvariants(snapshot, [
				vatBasisStamped,
				vatConservationCash,
				vatConservationAccrual,
			]);
			expect(await checkLedgerConservation(db.adapter)).toEqual([]);
		}, 120_000);

		it("posts no VAT on a held part payment and keeps VAT totals grouped by currency and basis", async () => {
			const customer = await seedCustomer("held");
			const openDraft = await db.internal.createInvoice({
				currency: Currency.KES,
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				partial_payments: "disallowed",
			});
			await db.internal.createInvoiceItem({
				invoice_id: openDraft.id,
				description: "Pro plan",
				quantity: 1,
				unit_amount: 129_310,
				currency: Currency.KES,
			});
			await db.update(
				"invoice_line_items",
				{ tax_amount: 20_690 },
				{ invoice_id: stripPrefix(openDraft.id) },
			);
			await db.update(
				"invoices",
				{ tax: 20_690, total: 150_000, amount_due: 150_000 },
				{ id: stripPrefix(openDraft.id) },
			);
			const open = await db.internal.finalizeInvoice(openDraft.id);
			expect(open).not.toBeNull();

			const heldIntent = await db.internal.createPaymentIntent({
				amount: 50_000,
				currency: Currency.KES,
				phone_number: "+254700200001",
				customer_id: customer.id,
				provider: "daraja",
				invoice_id: open!.id,
			});
			await db.internal.updatePaymentIntentStatusIfCurrent(
				heldIntent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{
					status: PaymentIntentStatus.SUCCEEDED,
					provider_transaction_id: `HELD_${randomUUID().slice(0, 8)}`,
					completed_at: new Date(),
				},
			);
			const heldTx = await db.internal.createTransaction({
				customer_id: customer.id,
				payment_intent_id: heldIntent.id,
				amount: 50_000,
				currency: Currency.KES,
				provider: "daraja",
				provider_reference: `HELD_TX_${randomUUID().slice(0, 8)}`,
				type: Transaction.PAYMENT,
				status: TransactionStatus.COMPLETED,
			});
			await postRefundableCapture(db.adapter, {
				paymentIntentId: heldIntent.id,
				amount: 50_000,
				currency: Currency.KES,
				provider: "daraja",
				transactionId: heldTx.id,
			});

			const heldLegs = await db.select("ledger_entries", {
				source_type: "payment_intent",
				source_id: stripPrefix(heldIntent.id),
			});
			expect(
				heldLegs.some(
					(row) => String(row.account) === LedgerAccount.VAT_PAYABLE,
				),
			).toBe(false);
			expect(
				heldLegs
					.map((row) => ({
						account: String(row.account),
						amount: Number(row.amount),
					}))
					.toSorted((a, b) => a.account.localeCompare(b.account)),
			).toEqual([
				{ account: LedgerAccount.PROVIDER_CLEARING, amount: 50_000 },
				{ account: LedgerAccount.REFUNDS_PAYABLE, amount: 50_000 },
			]);

			const receiptId = randomUUID();
			await db.insert("payment_receipts", {
				id: receiptId,
				provider: "daraja",
				provider_transaction_id: `BAL_${randomUUID().slice(0, 8)}`,
				payment_reference: open!.number!,
				amount: 40_000,
				currency: Currency.KES,
				provider_transaction_time: "20261125120000",
				payer_phone_number: "+254700200001",
				raw: JSON.stringify({}),
				status: "SETTLED",
				status_changes: JSON.stringify([]),
				network: "mpesa",
				asset_id: "KES",
				asset_amount: "40000",
				account: "174379",
				occurred_at: new Date(),
				settled_at: new Date(),
			});
			const balanceIntent = await db.internal.createPaymentIntent({
				amount: 40_000,
				currency: Currency.KES,
				phone_number: "+254700200001",
				customer_id: customer.id,
				provider: "daraja",
			});
			await db.internal.updatePaymentIntentStatusIfCurrent(
				balanceIntent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{
					status: PaymentIntentStatus.SUCCEEDED,
					provider_transaction_id: `BAL_${randomUUID().slice(0, 8)}`,
					completed_at: new Date(),
				},
			);
			await creditBalance(
				db.internal,
				db.adapter,
				{
					customerId: stripPrefix(customer.id),
					type: "PAYMENT_RECEIPT",
					amount: 40_000,
					currency: Currency.KES,
					paymentReceiptId: receiptId,
					paymentIntentId: balanceIntent.id,
					fundedByProvider: KES_MPESA.network,
				},
				{ apiVersion: "2026-11-26" },
			);
			const balanceLegs = await db.select("ledger_entries", {
				source_type: "payment_intent",
				source_id: stripPrefix(balanceIntent.id),
			});
			expect(
				balanceLegs.some(
					(row) => String(row.account) === LedgerAccount.VAT_PAYABLE,
				),
			).toBe(false);

			const usdCustomer = await seedCustomer("usd");
			const usdDraft = await db.internal.createInvoice({
				currency: Currency.USD,
				customer_id: usdCustomer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			await getAdapterOperations(db.adapter).create("invoice_line_items", {
				invoice_id: stripPrefix(usdDraft.id),
				description: "USD Pro plan",
				quantity: 1,
				unit_amount: 10_000,
				amount: 10_000,
				discount_amount: 0,
				tax_amount: 1_600,
				currency: Currency.USD,
				metadata: {},
			});
			await db.update(
				"invoices",
				{ subtotal: 10_000, tax: 1_600, total: 11_600, amount_due: 11_600 },
				{ id: stripPrefix(usdDraft.id) },
			);
			const usdOpen = await db.internal.finalizeInvoice(usdDraft.id);
			const usdIntent = await db.internal.createPaymentIntent({
				amount: 11_600,
				currency: Currency.USD,
				customer_id: usdCustomer.id,
				provider: "EVM",
				invoice_id: usdOpen!.id,
			});
			await runWithTransaction(
				db.adapter,
				async () => {
					const succeeded =
						await db.internal.updatePaymentIntentStatusIfCurrent(
							usdIntent.id,
							[PaymentIntentStatus.REQUIRES_CONFIRMATION],
							{
								status: PaymentIntentStatus.SUCCEEDED,
								completed_at: new Date(),
							},
						);
					await postPaymentCapture(
						db.adapter,
						db.internal,
						captureContext,
						succeeded!,
					);
					await applySucceededPaymentToInvoice(db.internal, succeeded!, {
						apiVersion: "2026-11-26",
						requestId: `req_${randomUUID().slice(0, 8)}`,
						refundUnapplied: true,
					});
				},
				{ requireTransaction: true },
			);

			const vatBalances = (await readLedgerBalances(db.adapter))
				.filter((row) => row.account === LedgerAccount.VAT_PAYABLE)
				.toSorted((a, b) => a.currency.localeCompare(b.currency));
			expect(vatBalances).toEqual([
				{
					account: LedgerAccount.VAT_PAYABLE,
					currency: "KES",
					debit: 0,
					credit: 20_690,
				},
				{
					account: LedgerAccount.VAT_PAYABLE,
					currency: "USD",
					debit: 0,
					credit: 1_600,
				},
			]);
			expect(await readVatTotalsByCurrencyAndBasis(db.adapter)).toEqual([
				{
					currency: "KES",
					basis: "cash",
					credited: 20_690,
					debited: 0,
					balance: 20_690,
				},
				{
					currency: "USD",
					basis: "cash",
					credited: 1_600,
					debited: 0,
					balance: 1_600,
				},
			]);

			const snapshot = await readVatSnapshot(db);
			assertInvariants(snapshot, [
				vatBasisStamped,
				vatConservationCash,
				vatConservationAccrual,
			]);
			expect(await checkLedgerConservation(db.adapter)).toEqual([]);
		}, 120_000);
	},
);
