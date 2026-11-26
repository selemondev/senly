import { randomUUID } from "node:crypto";

import {
	column,
	defineTable,
	foreignKey,
	immutable,
	index,
	positive,
	unique,
} from "@senly/schema";
import type { ColumnIR, TableIR } from "@senly/schema/engine";
import { buildSchema } from "@senly/schema/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SENLY_TABLES_VERSION } from "@/core/db/schema";
import {
	assertInvariants,
	checkInvariants,
	noCrossCurrencyApplication,
	perCurrencyConservation,
	type CreditNoteRow,
	type CustomerBalanceTransactionRow,
	type InvoiceLineItemRow,
	type InvoiceRow,
	type LedgerLeg,
	type PaymentAttemptRow,
	type PaymentIntentRow,
	type PaymentReceiptRow,
	type RefundRow,
	type RevenueRecognitionSliceRow,
	type Snapshot,
} from "@/core/invariants";
import { resolveSenlyTablesAtVersion } from "@/core/schema-registry";
import type { MigratedDatabase } from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import { runPendingSteps } from "../../src/migrations/run-steps";
import { providerLedgerAccounts } from "../../src/migrations/steps/2026-11-22-01-provider-ledger-accounts";
import { currencyColumns } from "../../src/migrations/steps/2026-11-24-07-currency-columns";

const RETYPED = [
	"agent_orders",
	"agent_quotes",
	"credit_notes",
	"customer_balance_transactions",
	"discount_redemptions",
	"invoice_line_items",
	"invoices",
	"ledger_entries",
	"payment_intents",
	"payment_receipts",
	"payouts",
	"price_tiers",
	"prices",
	"refunds",
	"transactions",
];

const ADDED = [
	"subscriptions",
	"checkout_sessions",
	"payment_links",
	"revenue_recognition_slices",
	"provider_callbacks",
];

const WIDENED = new Map(
	Object.entries({
		agent_authorization_policies: ["max_amount"],
		agent_orders: ["total_amount"],
		agent_quotes: ["total_amount"],
		credit_notes: ["amount", "tax"],
		customer_balance_transactions: ["amount"],
		discounts: ["value", "minimum_amount", "maximum_discount_amount"],
		payment_intents: ["amount"],
		payment_receipts: ["amount"],
		payouts: ["amount", "fee"],
		price_tiers: ["unit_amount", "flat_amount"],
		prices: ["unit_amount", "billing_threshold_amount_gte"],
		provider_callbacks: ["amount"],
		refunds: ["amount"],
		subscriptions: ["billing_threshold_amount_gte"],
		transactions: ["amount"],
	}),
);

const releasedCurrency: ColumnIR = defineTable("before", {
	currency: column
		.enum("currency", ["KES"] as const, { enumName: "currency_type" })
		.default("KES")
		.notNull(),
}).columns.currency;

const legacyLedgerEntries = defineTable(
	"ledger_entries",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		entryGroupId: column.uuid("entry_group_id").notNull(),
		account: column
			.enum(
				"account",
				[
					"MPESA_CLEARING",
					"CUSTOMER_RECEIVABLE",
					"REVENUE",
					"DEFERRED_REVENUE",
					"REFUNDS_PAYABLE",
					"CREDITS_LIABILITY",
					"VAT_PAYABLE",
					"CUSTOMER_BALANCE",
					"MPESA_B2C_UTILITY",
					"PAYOUTS_PAYABLE",
					"MPESA_FEES",
				] as const,
				{ enumName: "ledger_account" },
			)
			.notNull(),
		direction: column
			.enum("direction", ["DEBIT", "CREDIT"] as const, {
				enumName: "ledger_direction",
			})
			.notNull(),
		amount: column.bigint("amount").notNull(),
		currency: column
			.enum("currency", ["KES"] as const, { enumName: "currency_type" })
			.default("KES")
			.notNull(),
		sourceType: column.string("source_type", { length: 50 }).notNull(),
		sourceId: column.string("source_id", { length: 255 }).notNull(),
		transactionId: column.uuid("transaction_id"),
		description: column.text("description"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		ledgerEntriesEntryGroupIdxIndex: index("ledger_entries_entry_group_idx").on(
			table.entryGroupId,
		),
		ledgerEntriesAccountIdxIndex: index("ledger_entries_account_idx").on(
			table.account,
			table.createdAt,
		),
		ledgerEntriesSourceIdxIndex: index("ledger_entries_source_idx").on(
			table.sourceType,
			table.sourceId,
		),
		ledgerEntriesSourceClearingIdxUnique: unique(
			"ledger_entries_source_clearing_idx",
		)
			.on(table.sourceType, table.sourceId)
			.when(table.account.eq("MPESA_CLEARING")),
		ledgerEntriesSourceB2cUtilityIdxUnique: unique(
			"ledger_entries_source_b2c_utility_idx",
		)
			.on(table.sourceType, table.sourceId)
			.when(table.account.eq("MPESA_B2C_UTILITY")),
		ledgerEntriesAmountCheck: positive(
			"ledger_entries_amount_check",
			table.amount,
		),
		ledgerEntriesTransactionIdTransactionsIdFk0ForeignKey: foreignKey(
			"ledger_entries_transaction_id_transactions_id_fk_0",
		)
			.columns(table.transactionId)
			.references((schema) => schema.transactionSchema!.id!)
			.onDelete("restrict"),
		ledgerEntriesImmutable: immutable(),
	}),
);

const integerLiterals = <Node>(node: Node): Node =>
	JSON.parse(
		JSON.stringify(node, (_key, value) =>
			value?.constructor === BigInt ? Number(value) : value,
		),
	);

const releasedTable = (table: TableIR): TableIR => {
	if (table.name === "ledger_entries") return legacyLedgerEntries.$ir();
	const widened = WIDENED.get(table.name) ?? [];
	const columns = Object.entries(table.columns).flatMap(
		([field, entry]): [string, ColumnIR][] => {
			if (entry.name === "currency") {
				if (ADDED.includes(table.name)) return [];
				if (RETYPED.includes(table.name)) return [[field, releasedCurrency]];
			}
			return [
				[
					field,
					widened.includes(entry.name)
						? integerLiterals({ ...entry, type: "integer" })
						: entry,
				],
			];
		},
	);
	const checks = [];
	for (const entry of table.checks) {
		if (entry.name === `${table.name}_currency_check`) continue;
		checks.push(widened.length > 0 ? integerLiterals(entry) : entry);
	}
	return {
		...table,
		columns: Object.fromEntries(columns),
		checks,
	};
};

const currentTables = resolveSenlyTablesAtVersion(SENLY_TABLES_VERSION).tables;

const legacyFixtureSchema = buildSchema({
	schemaVersion: SENLY_TABLES_VERSION,
	tables: Object.fromEntries(
		Object.entries(currentTables).map(([key, builder]) => [
			key,
			"$ir" in builder ? releasedTable(builder.$ir()) : builder,
		]),
	),
	plugins: [],
});

const loadFullSnapshot = async (db: MigratedDatabase): Promise<Snapshot> => {
	const [
		entries,
		invoices,
		lineItems,
		creditNotes,
		intents,
		attempts,
		receipts,
		refunds,
		balanceTxs,
		slices,
	] = await Promise.all([
		db.query("select * from ledger_entries"),
		db.query("select * from invoices"),
		db.query("select * from invoice_line_items"),
		db.query("select * from credit_notes"),
		db.query("select * from payment_intents"),
		db.query("select * from payment_attempts"),
		db.query("select * from payment_receipts"),
		db.query("select * from refunds"),
		db.query("select * from customer_balance_transactions"),
		db.query("select * from revenue_recognition_slices"),
	]);

	const ledgerLegs: LedgerLeg[] = entries.rows.map((row) => ({
		entryGroupId: String(row.entry_group_id),
		account: String(row.account),
		direction: String(row.direction) === "DEBIT" ? "DEBIT" : "CREDIT",
		amount: Number(row.amount),
		currency: String(row.currency),
		sourceType: String(row.source_type),
		sourceId: String(row.source_id),
		provider: row.provider ? String(row.provider) : null,
	}));

	const invoiceRows: InvoiceRow[] = invoices.rows.map((row) => ({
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
		paymentIntentId: row.payment_intent_id
			? String(row.payment_intent_id)
			: null,
		finalizedAt:
			row.finalized_at === null || row.finalized_at === undefined
				? null
				: row.finalized_at instanceof Date
					? row.finalized_at
					: String(row.finalized_at),
		vatBasis: row.vat_basis ? String(row.vat_basis) : null,
	}));

	const invoiceLineItemRows: InvoiceLineItemRow[] = lineItems.rows.map(
		(row) => ({
			id: String(row.id),
			invoiceId: String(row.invoice_id),
			currency: String(row.currency),
		}),
	);

	const creditNoteRows: CreditNoteRow[] = creditNotes.rows.map((row) => ({
		id: String(row.id),
		invoiceId: String(row.invoice_id),
		currency: String(row.currency),
		refundId: row.refund_id ? String(row.refund_id) : null,
	}));

	const paymentIntentRows: PaymentIntentRow[] = intents.rows.map((row) => ({
		id: String(row.id),
		status: String(row.status),
		amount: Number(row.amount),
		currency: String(row.currency),
		invoiceId: row.invoice_id ? String(row.invoice_id) : null,
	}));

	const paymentAttemptRows: PaymentAttemptRow[] = attempts.rows.map((row) => ({
		id: String(row.id),
		paymentIntentId: String(row.payment_intent_id),
		status: String(row.status),
		receiptId: row.receipt_id ? String(row.receipt_id) : null,
		currency: String(row.currency),
	}));

	const paymentReceiptRows: PaymentReceiptRow[] = receipts.rows.map((row) => ({
		id: String(row.id),
		paymentIntentId: row.payment_intent_id
			? String(row.payment_intent_id)
			: null,
		matchedInvoiceId: row.matched_invoice_id
			? String(row.matched_invoice_id)
			: null,
		status: String(row.status),
		currency: String(row.currency),
	}));

	const refundRows: RefundRow[] = refunds.rows.map((row) => ({
		id: String(row.id),
		paymentIntentId: String(row.payment_intent_id),
		currency: String(row.currency),
	}));

	const customerBalanceTransactionRows: CustomerBalanceTransactionRow[] =
		balanceTxs.rows.map((row) => ({
			id: String(row.id),
			customerId: String(row.customer_id),
			currency: String(row.currency),
			invoiceId: row.invoice_id ? String(row.invoice_id) : null,
			paymentIntentId: row.payment_intent_id
				? String(row.payment_intent_id)
				: null,
			refundId: row.refund_id ? String(row.refund_id) : null,
			paymentReceiptId: row.payment_receipt_id
				? String(row.payment_receipt_id)
				: null,
		}));

	const sliceRows: RevenueRecognitionSliceRow[] = slices.rows.map((row) => ({
		id: String(row.id),
		invoiceId: String(row.invoice_id),
		currency: String(row.currency),
	}));

	return {
		ledgerLegs,
		invoices: invoiceRows,
		invoiceLineItems: invoiceLineItemRows,
		creditNotes: creditNoteRows,
		paymentIntents: paymentIntentRows,
		paymentAttempts: paymentAttemptRows,
		paymentReceipts: paymentReceiptRows,
		refunds: refundRows,
		customerBalanceTransactions: customerBalanceTransactionRows,
		revenueRecognitionSlices: sliceRows,
		payoutPortProviders: new Set(["DARAJA"]),
	};
};

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"Phase 3 migrated fixture invariants on %s",
	(engine) => {
		let db: MigratedDatabase;
		const dialect = engine === "postgres:16" ? "postgres" : "mysql";
		const at = new Date("2026-11-20T09:00:00.000Z");
		const later = new Date("2026-12-20T09:00:00.000Z");

		const ids = {
			customer: randomUUID(),
			paidInvoice: randomUUID(),
			openInvoice: randomUUID(),
			creditNote: randomUUID(),
			intent: randomUUID(),
			receipt: randomUUID(),
			attempt: randomUUID(),
			refund: randomUUID(),
			cbtInvoice: randomUUID(),
			cbtRefund: randomUUID(),
			slice: randomUUID(),
			captureGroup: randomUUID(),
			payoutGroup: randomUUID(),
			feeGroup: randomUUID(),
			cbtGroup: randomUUID(),
			payoutId: randomUUID(),
		};

		beforeAll(async () => {
			db = await startMigratedDatabase(engine, legacyFixtureSchema);
			const rows: Parameters<MigratedDatabase["insert"]>[] = [
				[
					"customers",
					{
						id: ids.customer,
						first_name: "Amina",
						email: `${ids.customer}@example.com`,
					},
				],
				[
					"invoices",
					{
						id: ids.paidInvoice,
						customer_id: ids.customer,
						number: "INV-0001",
						status: "PAID",
						subtotal: 100_000,
						tax: 16_000,
						discount: 0,
						total: 116_000,
						amount_paid: 116_000,
						amount_due: 0,
						finalized_at: at,
						paid_at: at,
						vat_basis: "cash",
					},
				],
				[
					"invoices",
					{
						id: ids.openInvoice,
						customer_id: ids.customer,
						number: "INV-0002",
						status: "OPEN",
						subtotal: 50_000,
						tax: 0,
						discount: 0,
						total: 50_000,
						amount_paid: 0,
						amount_credited: 10_000,
						amount_due: 40_000,
						finalized_at: at,
						vat_basis: "cash",
					},
				],
				[
					"invoice_line_items",
					{
						invoice_id: ids.paidInvoice,
						description: "Pro plan",
						quantity: 1,
						unit_amount: 100_000,
						amount: 100_000,
						tax_amount: 16_000,
					},
				],
				[
					"invoice_line_items",
					{
						invoice_id: ids.openInvoice,
						description: "Add-on seats",
						quantity: 2,
						unit_amount: 25_000,
						amount: 50_000,
					},
				],
				[
					"payment_intents",
					{
						id: ids.intent,
						customer_id: ids.customer,
						invoice_id: ids.paidInvoice,
						amount: 116_000,
						phone_number: "254708374149",
						payment_provider: "DARAJA",
						status: "SUCCEEDED",
						amount_received: 116_000,
						completed_at: at,
					},
				],
				[
					"payment_receipts",
					{
						id: ids.receipt,
						provider: "DARAJA",
						provider_transaction_id: "SKL_PHASE3_001",
						payment_reference: "INV-0001",
						matched_invoice_id: ids.paidInvoice,
						payment_intent_id: ids.intent,
						amount: 116_000,
						provider_transaction_time: "20261120090000",
						provider_recorded_at: at,
						receiver_account_id: "600000",
						payer_phone_number: "254708374149",
						raw_payload: "{}",
						status: "SETTLED",
						status_changes: "[]",
						network: "mpesa",
						asset_id: "KES",
						asset_amount: "116000",
						account: "600000",
						occurred_at: at,
					},
				],
				[
					"payment_attempts",
					{
						id: ids.attempt,
						payment_intent_id: ids.intent,
						provider: "DARAJA",
						network: "mpesa",
						account: "600000",
						flow: "PUSH_PROMPT",
						status: "SUCCEEDED",
						amount: 116_000,
						currency: "KES",
						asset_id: "KES",
						asset_symbol: "KES",
						asset_decimals: 2,
						asset_unit: "KES",
						asset_amount: "116000",
						receipt_id: ids.receipt,
					},
				],
				[
					"refunds",
					{
						id: ids.refund,
						payment_intent_id: ids.intent,
						customer_id: ids.customer,
						amount: 20_000,
						provider: "DARAJA",
						status: "SUCCEEDED",
						succeeded_at: at,
					},
				],
				[
					"credit_notes",
					{
						id: ids.creditNote,
						number: "CN-0001",
						invoice_id: ids.openInvoice,
						customer_id: ids.customer,
						outcome: "REDUCE_AMOUNT_DUE",
						amount: 10_000,
					},
				],
				[
					"customer_balance_transactions",
					{
						id: ids.cbtInvoice,
						customer_id: ids.customer,
						amount: 5_000,
						ending_balance: 5_000,
						type: "ADJUSTMENT",
						invoice_id: ids.openInvoice,
						payment_intent_id: ids.intent,
						payment_receipt_id: ids.receipt,
					},
				],
				[
					"customer_balance_transactions",
					{
						id: ids.cbtRefund,
						customer_id: ids.customer,
						amount: 20_000,
						ending_balance: 25_000,
						type: "REFUND",
						refund_id: ids.refund,
					},
				],
				[
					"revenue_recognition_slices",
					{
						id: ids.slice,
						invoice_id: ids.paidInvoice,
						recognize_at: later,
						amount: 100_000,
					},
				],
				[
					"ledger_entries",
					{
						id: randomUUID(),
						entry_group_id: ids.captureGroup,
						account: "MPESA_CLEARING",
						direction: "DEBIT",
						amount: 116_000,
						source_type: "payment_intent",
						source_id: ids.intent,
					},
				],
				[
					"ledger_entries",
					{
						id: randomUUID(),
						entry_group_id: ids.captureGroup,
						account: "REVENUE",
						direction: "CREDIT",
						amount: 100_000,
						source_type: "payment_intent",
						source_id: ids.intent,
					},
				],
				[
					"ledger_entries",
					{
						id: randomUUID(),
						entry_group_id: ids.captureGroup,
						account: "VAT_PAYABLE",
						direction: "CREDIT",
						amount: 16_000,
						source_type: "payment_intent",
						source_id: ids.intent,
					},
				],
				[
					"ledger_entries",
					{
						id: randomUUID(),
						entry_group_id: ids.payoutGroup,
						account: "PAYOUTS_PAYABLE",
						direction: "DEBIT",
						amount: 20_000,
						source_type: "payout",
						source_id: ids.payoutId,
					},
				],
				[
					"ledger_entries",
					{
						id: randomUUID(),
						entry_group_id: ids.payoutGroup,
						account: "MPESA_B2C_UTILITY",
						direction: "CREDIT",
						amount: 20_000,
						source_type: "payout",
						source_id: ids.payoutId,
					},
				],
				[
					"ledger_entries",
					{
						id: randomUUID(),
						entry_group_id: ids.feeGroup,
						account: "MPESA_FEES",
						direction: "DEBIT",
						amount: 250,
						source_type: "payout_fee",
						source_id: ids.payoutId,
					},
				],
				[
					"ledger_entries",
					{
						id: randomUUID(),
						entry_group_id: ids.feeGroup,
						account: "MPESA_B2C_UTILITY",
						direction: "CREDIT",
						amount: 250,
						source_type: "payout_fee",
						source_id: ids.payoutId,
					},
				],
				[
					"ledger_entries",
					{
						id: randomUUID(),
						entry_group_id: ids.cbtGroup,
						account: "CUSTOMER_BALANCE",
						direction: "DEBIT",
						amount: 5_000,
						source_type: "customer_balance_transaction",
						source_id: ids.cbtInvoice,
					},
				],
				[
					"ledger_entries",
					{
						id: randomUUID(),
						entry_group_id: ids.cbtGroup,
						account: "REVENUE",
						direction: "CREDIT",
						amount: 5_000,
						source_type: "customer_balance_transaction",
						source_id: ids.cbtInvoice,
					},
				],
			];
			for (const [table, row] of rows) await db.insert(table, row);
			await db.update(
				"invoices",
				{ payment_intent_id: ids.intent },
				{ id: ids.paidInvoice },
			);

			const ran = await runPendingSteps(
				{
					query: db.query,
					dialect,
					steps: [providerLedgerAccounts, currencyColumns],
					schemaTables: new Set([...RETYPED, ...ADDED]),
					rerun: "npx @senly/cli migrate",
				},
				"before_diff",
			);
			expect(ran).toEqual([providerLedgerAccounts.id, currencyColumns.id]);
			await db.apply(await db.plan());
		}, 600_000);

		afterAll(async () => {
			await db?.teardown();
		}, 60_000);

		it("migrates legacy KES rows and passes perCurrencyConservation, noCrossCurrencyApplication, and all invariants", async () => {
			const snapshot = await loadFullSnapshot(db);

			expect(snapshot.ledgerLegs?.length).toBe(9);
			expect(snapshot.invoices?.length).toBe(2);
			expect(snapshot.invoiceLineItems?.length).toBe(2);
			expect(snapshot.creditNotes?.length).toBe(1);
			expect(snapshot.paymentIntents?.length).toBe(1);
			expect(snapshot.paymentAttempts?.length).toBe(1);
			expect(snapshot.paymentReceipts?.length).toBe(1);
			expect(snapshot.refunds?.length).toBe(1);
			expect(snapshot.customerBalanceTransactions?.length).toBe(2);
			expect(snapshot.revenueRecognitionSlices?.length).toBe(1);

			expect(
				checkInvariants(snapshot, [
					perCurrencyConservation,
					noCrossCurrencyApplication,
				]),
			).toEqual([]);
			expect(() => assertInvariants(snapshot)).not.toThrow();

			const corruptedRefundSnapshot: Snapshot = {
				...snapshot,
				refunds: snapshot.refunds!.map((refund) => ({
					...refund,
					currency: "USD",
				})),
			};
			expect(
				checkInvariants(corruptedRefundSnapshot, [
					noCrossCurrencyApplication,
				]).some((v) => v.invariant === "I26_NO_CROSS_CURRENCY_APPLICATION"),
			).toBe(true);
		});
	},
);
