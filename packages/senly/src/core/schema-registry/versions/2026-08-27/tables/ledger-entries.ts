/**
 * Version snapshot: 2026-08-27
 * Table: ledger_entries
 *
 * Source of truth for `ledgerEntrySchema` at the pre-production 2026-08-27 baseline.
 */
import {
	column,
	defineTable,
	foreignKey,
	immutable,
	index,
	positive,
} from "@senly/schema";

export const ledgerEntrySchema = defineTable(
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
					"REFUNDS_PAYABLE",
					"CREDITS_LIABILITY",
					"VAT_PAYABLE",
				] as const,
				{ enumName: "ledger_account" },
			)
			.notNull(),
		direction: column
			.enum("direction", ["DEBIT", "CREDIT"] as const, {
				enumName: "ledger_direction",
			})
			.notNull(),
		amount: column.integer("amount").notNull(),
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
