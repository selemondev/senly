import {
	check,
	column,
	defineTable,
	foreignKey,
	index,
	nonNegative,
} from "@senly/schema";

export const revenueRecognitionSliceSchema = defineTable(
	"revenue_recognition_slices",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		invoiceId: column.uuid("invoice_id").notNull(),
		subscriptionId: column.uuid("subscription_id"),
		recognizeAt: column.timestamptz("recognize_at").notNull(),
		amount: column.bigint("amount").notNull(),
		recognizedAt: column.timestamptz("recognized_at"),
		currency: column.string("currency", { length: 3 }).notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		revenueRecognitionSlicesCurrencyCheck: check(
			"revenue_recognition_slices_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
		revenueRecognitionSlicesDueIdxIndex: index(
			"revenue_recognition_slices_due_idx",
		).on(table.recognizedAt, table.recognizeAt),
		revenueRecognitionSlicesInvoiceIdxIndex: index(
			"revenue_recognition_slices_invoice_idx",
		).on(table.invoiceId),
		revenueRecognitionSlicesSubscriptionIdxIndex: index(
			"revenue_recognition_slices_subscription_idx",
		).on(table.subscriptionId),
		revenueRecognitionSlicesAmountCheck: nonNegative(
			"revenue_recognition_slices_amount_check",
			table.amount,
		),
		revenueRecognitionSlicesInvoiceIdInvoicesIdFk0ForeignKey: foreignKey(
			"revenue_recognition_slices_invoice_id_invoices_id_fk_0",
		)
			.columns(table.invoiceId)
			.references((schema) => schema.invoiceSchema!.id!)
			.onDelete("restrict"),
	}),
);
