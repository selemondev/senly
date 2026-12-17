import {
	check,
	column,
	defineTable,
	foreignKey,
	immutable,
	index,
	positive,
	unique,
} from "@senly/schema";

export const vatBadDebtReliefSchema = defineTable(
	"vat_bad_debt_reliefs",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		invoiceId: column.uuid("invoice_id").notNull(),
		currency: column.string("currency", { length: 3 }).notNull(),
		amount: column.bigint("amount").notNull(),
		actor: column.string("actor", { length: 255 }).notNull(),
		note: column.text("note").notNull(),
		idempotencyKey: column.string("idempotency_key", { length: 255 }).notNull(),
		recordedAt: column.timestamptz("recorded_at").notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		vatBadDebtReliefsInvoiceIdxIndex: index(
			"vat_bad_debt_reliefs_invoice_idx",
		).on(table.invoiceId),
		vatBadDebtReliefsIdempotencyKeyIdxUnique: unique(
			"vat_bad_debt_reliefs_idempotency_key_idx",
		).on(table.idempotencyKey),
		vatBadDebtReliefsAmountCheck: positive(
			"vat_bad_debt_reliefs_amount_check",
			table.amount,
		),
		vatBadDebtReliefsCurrencyCheck: check(
			"vat_bad_debt_reliefs_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
		vatBadDebtReliefsInvoiceIdFk: foreignKey(
			"vat_bad_debt_reliefs_invoice_id_fk",
		)
			.columns(table.invoiceId)
			.references((schema) => schema.invoiceSchema!.id!)
			.onDelete("restrict"),
		vatBadDebtReliefsImmutable: immutable(),
	}),
);
