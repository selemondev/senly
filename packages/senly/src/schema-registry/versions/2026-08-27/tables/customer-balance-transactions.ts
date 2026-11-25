import {
	check,
	column,
	defineTable,
	foreignKey,
	immutable,
	index,
	nonNegative,
	unique,
} from "@senly/schema";

export const customerBalanceTransactionSchema = defineTable(
	"customer_balance_transactions",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		customerId: column.uuid("customer_id").notNull(),
		amount: column.bigint("amount").notNull(),
		endingBalance: column.bigint("ending_balance").notNull(),
		type: column
			.enum(
				"type",
				[
					"PRORATION_CREDIT",
					"PAYMENT_RECEIPT",
					"INVOICE_APPLIED",
					"INVOICE_VOID_RETURNED",
					"REFUND",
					"REFUND_RETURNED",
					"REFUND_RECLAIMED",
					"ADJUSTMENT",
					"CREDIT_NOTE",
					"CREDIT_NOTE_VOID",
					"PAYOUT",
					"PAYOUT_RETURNED",
					"PAYOUT_RECLAIMED",
				] as const,
				{ enumName: "customer_balance_transaction_type" },
			)
			.notNull(),
		currency: column.string("currency", { length: 3 }).notNull(),
		description: column.text("description"),
		metadata: column.json("metadata"),
		idempotencyKey: column.string("idempotency_key", { length: 255 }),
		invoiceId: column.uuid("invoice_id"),
		subscriptionId: column.uuid("subscription_id"),
		paymentReceiptId: column.uuid("payment_receipt_id"),
		paymentIntentId: column.uuid("payment_intent_id"),
		refundId: column.uuid("refund_id"),
		payoutId: column.uuid("payout_id"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		customerBalanceTransactionsCurrencyCheck: check(
			"customer_balance_transactions_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
		customerBalanceTransactionsCustomerIdx: index(
			"customer_balance_transactions_customer_idx",
		).on(table.customerId, table.createdAt, table.id),
		cbtInvoiceIdx: index("cbt_invoice_idx").on(table.invoiceId),
		cbtProrationSubscriptionIdx: unique("cbt_proration_subscription_idx")
			.on(table.subscriptionId)
			.when(table.type.eq("PRORATION_CREDIT")),
		cbtPaymentReceiptIdx: unique("cbt_payment_receipt_idx")
			.on(table.paymentReceiptId)
			.when(table.type.eq("PAYMENT_RECEIPT")),
		cbtRefundIdx: unique("cbt_refund_idx")
			.on(table.refundId)
			.when(table.type.eq("REFUND")),
		cbtRefundReturnedIdx: unique("cbt_refund_returned_idx")
			.on(table.refundId)
			.when(table.type.eq("REFUND_RETURNED")),
		cbtRefundReclaimedIdx: unique("cbt_refund_reclaimed_idx")
			.on(table.refundId)
			.when(table.type.eq("REFUND_RECLAIMED")),
		cbtPayoutIdx: unique("cbt_payout_idx")
			.on(table.payoutId)
			.when(table.type.eq("PAYOUT")),
		cbtPayoutReturnedIdx: unique("cbt_payout_returned_idx")
			.on(table.payoutId)
			.when(table.type.eq("PAYOUT_RETURNED")),
		cbtPayoutReclaimedIdx: unique("cbt_payout_reclaimed_idx")
			.on(table.payoutId)
			.when(table.type.eq("PAYOUT_RECLAIMED")),
		cbtIdempotencyIdx: unique("cbt_idempotency_idx")
			.on(table.customerId, table.idempotencyKey)
			.when(table.idempotencyKey.isNotNull()),
		customerBalanceTransactionsAmountCheck: check(
			"customer_balance_transactions_amount_check",
			table.amount.ne(0n),
		),
		customerBalanceTransactionsEndingBalanceCheck: nonNegative(
			"customer_balance_transactions_ending_balance_check",
			table.endingBalance,
		),
		customerBalanceTransactionsCustomerFk: foreignKey(
			"customer_balance_transactions_customer_fk",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
		customerBalanceTransactionsInvoiceFk: foreignKey(
			"customer_balance_transactions_invoice_fk",
		)
			.columns(table.invoiceId)
			.references((schema) => schema.invoiceSchema!.id!)
			.onDelete("restrict"),
		customerBalanceTransactionsSubscriptionFk: foreignKey(
			"customer_balance_transactions_subscription_fk",
		)
			.columns(table.subscriptionId)
			.references((schema) => schema.subscriptionSchema!.id!)
			.onDelete("restrict"),
		customerBalanceTransactionsPaymentReceiptFk: foreignKey(
			"customer_balance_transactions_payment_receipt_fk",
		)
			.columns(table.paymentReceiptId)
			.references((schema) => schema.paymentReceiptSchema!.id!)
			.onDelete("restrict"),
		customerBalanceTransactionsPaymentIntentFk: foreignKey(
			"customer_balance_transactions_payment_intent_fk",
		)
			.columns(table.paymentIntentId)
			.references((schema) => schema.paymentIntentSchema!.id!)
			.onDelete("restrict"),
		customerBalanceTransactionsRefundFk: foreignKey(
			"customer_balance_transactions_refund_fk",
		)
			.columns(table.refundId)
			.references((schema) => schema.refundSchema!.id!)
			.onDelete("restrict"),
		customerBalanceTransactionsPayoutFk: foreignKey(
			"customer_balance_transactions_payout_fk",
		)
			.columns(table.payoutId)
			.references((schema) => schema.payoutSchema!.id!)
			.onDelete("restrict"),
		customerBalanceTransactionsImmutable: immutable(),
	}),
);
