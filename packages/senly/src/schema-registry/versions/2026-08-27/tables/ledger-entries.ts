import {
	check,
	column,
	defineTable,
	foreignKey,
	immutable,
	index,
	or,
	positive,
	unique,
} from "@senly/schema";

const PROVIDER_ACCOUNTS = [
	"PROVIDER_CLEARING",
	"PROVIDER_PAYOUT_FLOAT",
	"PROVIDER_FEES",
] as const;

export const ledgerEntrySchema = defineTable(
	"ledger_entries",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		entryGroupId: column.uuid("entry_group_id").notNull(),
		account: column
			.enum(
				"account",
				[
					"PROVIDER_CLEARING",
					"CUSTOMER_RECEIVABLE",
					"REVENUE",
					"DEFERRED_REVENUE",
					"REFUNDS_PAYABLE",
					"CREDITS_LIABILITY",
					"VAT_PAYABLE",
					"CUSTOMER_BALANCE",
					"PROVIDER_PAYOUT_FLOAT",
					"PAYOUTS_PAYABLE",
					"PROVIDER_FEES",
					"ROUNDING_DIFFERENCES",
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
		currency: column.string("currency", { length: 3 }).notNull(),
		sourceType: column.string("source_type", { length: 50 }).notNull(),
		sourceId: column.string("source_id", { length: 255 }).notNull(),
		transactionId: column.uuid("transaction_id"),
		description: column.text("description"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		effectiveAt: column.timestamptz("effective_at"),
		provider: column.string("provider", { length: 50 }),
	},
	(table) => ({
		ledgerEntriesCurrencyCheck: check(
			"ledger_entries_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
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
		ledgerEntriesCurrencyCreatedIdxIndex: index(
			"ledger_entries_currency_created_idx",
		).on(table.currency, table.createdAt),
		ledgerEntriesSourceClearingIdxUnique: unique(
			"ledger_entries_source_clearing_idx",
		)
			.on(table.sourceType, table.sourceId)
			.when(table.account.eq("PROVIDER_CLEARING")),
		ledgerEntriesSourceB2cUtilityIdxUnique: unique(
			"ledger_entries_source_b2c_utility_idx",
		)
			.on(table.sourceType, table.sourceId)
			.when(table.account.eq("PROVIDER_PAYOUT_FLOAT")),
		ledgerEntriesAmountCheck: positive(
			"ledger_entries_amount_check",
			table.amount,
		),
		ledgerEntriesProviderCheck: check(
			"ledger_entries_provider_check",
			or(table.account.notIn(PROVIDER_ACCOUNTS), table.provider.isNotNull()),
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
