import {
	check,
	column,
	defineTable,
	foreignKey,
	index,
	nonNegative,
	positive,
	unique,
} from "@senly/schema";

export const creditNoteSchema = defineTable(
	"credit_notes",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		number: column.string("number", { length: 32 }).notNull(),
		invoiceId: column.uuid("invoice_id").notNull(),
		customerId: column.uuid("customer_id").notNull(),
		status: column
			.enum("status", ["ISSUED", "VOID"] as const, {
				enumName: "credit_note_status",
			})
			.default("ISSUED")
			.notNull(),
		outcome: column
			.enum(
				"outcome",
				["REDUCE_AMOUNT_DUE", "REFUND", "CUSTOMER_BALANCE"] as const,
				{ enumName: "credit_note_outcome" },
			)
			.notNull(),
		reason: column
			.enum(
				"reason",
				[
					"DUPLICATE",
					"FRAUDULENT",
					"ORDER_CHANGE",
					"PRODUCT_UNSATISFACTORY",
					"OTHER",
				] as const,
				{ enumName: "credit_note_reason" },
			)
			.default("OTHER")
			.notNull(),
		amount: column.bigint("amount").notNull(),
		tax: column.bigint("tax").default(0n).notNull(),
		currency: column.string("currency", { length: 3 }).notNull(),
		lines: column.json("lines"),
		refundId: column.uuid("refund_id"),
		memo: column.text("memo"),
		metadata: column.json("metadata"),
		voidedAt: column.timestamptz("voided_at"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		creditNotesCurrencyCheck: check(
			"credit_notes_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
		creditNotesNumberIdx: unique("credit_notes_number_idx").on(table.number),
		creditNotesInvoiceIdx: index("credit_notes_invoice_idx").on(
			table.invoiceId,
			table.createdAt,
		),
		creditNotesCustomerIdx: index("credit_notes_customer_idx").on(
			table.customerId,
			table.createdAt,
		),
		creditNotesCreatedAtIdx: index("credit_notes_created_at_idx").on(
			table.createdAt,
		),
		creditNotesVoidedAtIdx: index("credit_notes_voided_at_idx").on(
			table.voidedAt,
		),
		creditNotesRefundIdx: unique("credit_notes_refund_idx")
			.on(table.refundId)
			.when(table.refundId.isNotNull()),
		creditNotesAmountCheck: positive("credit_notes_amount_check", table.amount),
		creditNotesTaxNonNegativeCheck: nonNegative(
			"credit_notes_tax_non_negative_check",
			table.tax,
		),
		creditNotesInvoiceFk: foreignKey("credit_notes_invoice_fk")
			.columns(table.invoiceId)
			.references((schema) => schema.invoiceSchema!.id!)
			.onDelete("restrict"),
		creditNotesCustomerFk: foreignKey("credit_notes_customer_fk")
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
		creditNotesRefundFk: foreignKey("credit_notes_refund_fk")
			.columns(table.refundId)
			.references((schema) => schema.refundSchema!.id!)
			.onDelete("restrict"),
	}),
);
