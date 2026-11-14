import {
	column,
	defineTable,
	foreignKey,
	immutable,
	index,
	positive,
	unique,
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
