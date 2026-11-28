import {
	and,
	check,
	column,
	defineTable,
	foreignKey,
	index,
	or,
	positive,
	positiveWhenPresent,
	unique,
} from "@senly/schema";

const PAYMENT_RECEIPT_STATUSES = [
	"DETECTED",
	"FINAL",
	"HELD",
	"SETTLED",
	"NEEDS_REVIEW",
	"UNMATCHED",
	"IGNORED",
	"DROPPED",
] as const;

export const paymentReceiptSchema = defineTable(
	"payment_receipts",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		provider: column.string("provider", { length: 50 }).notNull(),
		providerTransactionId: column
			.string("provider_transaction_id", { length: 255 })
			.notNull(),
		paymentReference: column
			.string("payment_reference", { length: 255 })
			.notNull(),
		amount: column.bigint("amount").notNull(),
		currency: column.string("currency", { length: 3 }).notNull(),
		providerTransactionTime: column
			.string("provider_transaction_time", { length: 14 })
			.notNull(),
		providerRecordedAt: column.timestamptz("provider_recorded_at").notNull(),
		receiverAccountId: column
			.string("receiver_account_id", { length: 50 })
			.notNull(),
		receiverReference: column.string("receiver_reference", { length: 255 }),
		accountBalanceSnapshot: column.string("account_balance_snapshot", {
			length: 255,
		}),
		externalReference: column.string("external_reference", { length: 255 }),
		payerPhoneNumber: column
			.string("payer_phone_number", { length: 255 })
			.notNull(),
		normalizedPayerPhoneNumber: column.string("normalized_payer_phone_number", {
			length: 20,
		}),
		payerIsMasked: column.boolean("payer_is_masked").default(false).notNull(),
		payerFirstName: column.string("payer_first_name", { length: 255 }),
		payerMiddleName: column.string("payer_middle_name", { length: 255 }),
		payerLastName: column.string("payer_last_name", { length: 255 }),
		matchedInvoiceId: column.uuid("matched_invoice_id"),
		paymentIntentId: column.uuid("payment_intent_id"),
		transactionRecordId: column.uuid("transaction_record_id"),
		rawPayload: column.json("raw_payload").notNull(),
		simulated: column.boolean("simulated").default(false).notNull(),
		status: column
			.enum("status", PAYMENT_RECEIPT_STATUSES, {
				enumName: "payment_receipt_status",
			})
			.notNull(),
		statusChanges: column.json("status_changes").notNull(),
		network: column.string("network", { length: 64 }).notNull(),
		assetId: column.string("asset_id", { length: 128 }).notNull(),
		assetAmount: column
			.decimal("asset_amount", { precision: 38, scale: 0 })
			.notNull(),
		payerType: column.string("payer_type", { length: 32 }),
		payerIdentifier: column.string("payer_identifier", { length: 255 }),
		payerHash: column.string("payer_hash", { length: 64 }),
		payerRemovedAt: column.timestamptz("payer_removed_at"),
		account: column.string("account", { length: 128 }).notNull(),
		occurredAt: column.timestamptz("occurred_at").notNull(),
		settledAt: column.timestamptz("settled_at"),
		settledAmount: column.bigint("settled_amount"),
		settledCurrency: column.string("settled_currency", { length: 3 }),
		reviewReason: column.string("review_reason", { length: 64 }),
		raw: column.json("raw"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		paymentReceiptsCurrencyCheck: check(
			"payment_receipts_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
		paymentReceiptsPaymentReferenceIdxIndex: index(
			"payment_receipts_payment_reference_idx",
		).on(table.paymentReference),
		paymentReceiptsInvoiceIdxIndex: index("payment_receipts_invoice_idx").on(
			table.matchedInvoiceId,
		),
		paymentReceiptsPaymentIntentIdxIndex: index(
			"payment_receipts_payment_intent_idx",
		).on(table.paymentIntentId),
		paymentReceiptsTransactionRecordIdxIndex: index(
			"payment_receipts_transaction_record_idx",
		).on(table.transactionRecordId),
		paymentReceiptsPayerRetentionIdxIndex: index(
			"payment_receipts_payer_retention_idx",
		).on(table.payerType, table.payerRemovedAt, table.settledAt),
		paymentReceiptsPayerRetentionUpdatedIdxIndex: index(
			"payment_receipts_payer_retention_updated_idx",
		).on(table.payerType, table.payerRemovedAt, table.updatedAt),
		paymentReceiptsProviderNetworkReceiptIdxUnique: unique(
			"payment_receipts_provider_network_receipt_idx",
		).on(table.provider, table.network, table.providerTransactionId),
		paymentReceiptsAmountCheck: positive(
			"payment_receipts_amount_check",
			table.amount,
		),
		paymentReceiptsSettledAmountCheck: positiveWhenPresent(
			"payment_receipts_settled_amount_check",
			table.settledAmount,
		),
		paymentReceiptsSettledCurrencyCheck: check(
			"payment_receipts_settled_currency_check",
			or(
				table.settledCurrency.isNull(),
				table.settledCurrency.matches("^[A-Z]{3}$"),
			),
		),
		paymentReceiptsSettledPairCheck: check(
			"payment_receipts_settled_pair_check",
			or(
				and(table.settledAmount.isNull(), table.settledCurrency.isNull()),
				and(table.settledAmount.isNotNull(), table.settledCurrency.isNotNull()),
			),
		),
		paymentReceiptsMatchedInvoiceIdInvoicesIdFk0ForeignKey: foreignKey(
			"payment_receipts_matched_invoice_id_invoices_id_fk_0",
		)
			.columns(table.matchedInvoiceId)
			.references((schema) => schema.invoiceSchema!.id!)
			.onDelete("set_null"),
		paymentReceiptsPaymentIntentIdPaymentIntentsIdFk1ForeignKey: foreignKey(
			"payment_receipts_payment_intent_id_payment_intents_id_fk_1",
		)
			.columns(table.paymentIntentId)
			.references((schema) => schema.paymentIntentSchema!.id!)
			.onDelete("set_null"),
		paymentReceiptsTransactionRecordIdTransactionsIdFk2ForeignKey: foreignKey(
			"payment_receipts_transaction_record_id_transactions_id_fk_2",
		)
			.columns(table.transactionRecordId)
			.references((schema) => schema.transactionSchema!.id!)
			.onDelete("set_null"),
	}),
);
