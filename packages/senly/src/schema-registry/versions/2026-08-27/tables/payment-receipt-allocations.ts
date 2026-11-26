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

export const paymentReceiptAllocationSchema = defineTable(
	"payment_receipt_allocations",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		receiptId: column.uuid("receipt_id").notNull(),
		paymentIntentId: column.uuid("payment_intent_id").notNull(),
		attemptId: column.uuid("attempt_id"),
		amount: column.bigint("amount").notNull(),
		currency: column.string("currency", { length: 3 }).notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		paymentReceiptAllocationsReceiptIntentIdxUnique: unique(
			"payment_receipt_allocations_receipt_intent_idx",
		).on(table.receiptId, table.paymentIntentId),
		paymentReceiptAllocationsIntentIdxIndex: index(
			"payment_receipt_allocations_intent_idx",
		).on(table.paymentIntentId),
		paymentReceiptAllocationsAttemptIdxIndex: index(
			"payment_receipt_allocations_attempt_idx",
		).on(table.attemptId),
		paymentReceiptAllocationsAmountCheck: positive(
			"payment_receipt_allocations_amount_check",
			table.amount,
		),
		paymentReceiptAllocationsCurrencyCheck: check(
			"payment_receipt_allocations_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
		paymentReceiptAllocationsReceiptIdFk: foreignKey(
			"payment_receipt_allocations_receipt_id_fk",
		)
			.columns(table.receiptId)
			.references((schema) => schema.paymentReceiptSchema!.id!)
			.onDelete("restrict"),
		paymentReceiptAllocationsPaymentIntentIdFk: foreignKey(
			"payment_receipt_allocations_payment_intent_id_fk",
		)
			.columns(table.paymentIntentId)
			.references((schema) => schema.paymentIntentSchema!.id!)
			.onDelete("restrict"),
		paymentReceiptAllocationsAttemptIdFk: foreignKey(
			"payment_receipt_allocations_attempt_id_fk",
		)
			.columns(table.attemptId)
			.references((schema) => schema.paymentAttemptSchema!.id!)
			.onDelete("restrict"),
		paymentReceiptAllocationsImmutable: immutable(),
	}),
);
