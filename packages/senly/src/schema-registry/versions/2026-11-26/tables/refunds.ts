import {
	check,
	column,
	defineTable,
	foreignKey,
	freezeWhen,
	index,
	positive,
	requiredWhen,
	unique,
} from "@senly/schema";

export const refundSchema = defineTable(
	"refunds",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		paymentIntentId: column.uuid("payment_intent_id").notNull(),
		transactionId: column.uuid("transaction_id"),
		customerId: column.uuid("customer_id").notNull(),
		amount: column.bigint("amount").notNull(),
		fromBalance: column.boolean("from_balance").default(false).notNull(),
		currency: column.string("currency", { length: 3 }).notNull(),
		reason: column
			.enum(
				"reason",
				[
					"REQUESTED_BY_CUSTOMER",
					"DUPLICATE",
					"FRAUDULENT",
					"OTHER",
					"EXTERNAL_REVERSAL",
					"RESOLUTION_CORRECTION",
					"TRANSFER_MISSING",
				] as const,
				{ enumName: "refund_reason" },
			)
			.default("OTHER")
			.notNull(),
		status: column
			.enum(
				"status",
				["PENDING", "PROCESSING", "SUCCEEDED", "FAILED", "CANCELED"] as const,
				{ enumName: "refund_status" },
			)
			.default("PENDING")
			.notNull(),
		provider: column.string("provider", { length: 50 }).notNull(),
		reference: column.string("reference", { length: 100 }),
		providerReference: column.string("provider_reference", { length: 255 }),
		sendStatus: column
			.enum(
				"send_status",
				[
					"not_sent",
					"sent",
					"outcome_unknown",
					"answered",
					"exhausted",
				] as const,
				{ enumName: "provider_request_status" },
			)
			.default("not_sent")
			.notNull(),
		sentAt: column.timestamptz("sent_at"),
		providerMetadata: column.json("provider_metadata"),
		idempotencyKey: column.string("idempotency_key", { length: 255 }),
		lastError: column.json("last_error"),
		description: column.text("description"),
		metadata: column.json("metadata"),
		succeededAt: column.timestamptz("succeeded_at"),
		failedAt: column.timestamptz("failed_at"),
		canceledAt: column.timestamptz("canceled_at"),
		testClockId: column.uuid("test_clock_id"),
		network: column.string("network", { length: 64 }),
		providerReceipt: column.string("provider_receipt", { length: 255 }),
		destination: column.string("destination", { length: 255 }),
		destinationOverride: column
			.boolean("destination_override")
			.default(false)
			.notNull(),
		sourceOverride: column.boolean("source_override").default(false).notNull(),
		sentFrom: column.string("sent_from", { length: 255 }),
		reviewRequiredAt: column.timestamptz("review_required_at"),
		reviewReason: column.string("review_reason", { length: 64 }),
		transferStatus: column.enum(
			"transfer_status",
			[
				"awaiting_approval",
				"awaiting_transfer",
				"checking",
				"verified",
				"rejected",
				"missing",
			] as const,
			{ enumName: "refund_transfer_status" },
		),
		transferNotFoundSince: column.timestamptz("transfer_not_found_since"),
		transferCheckedAt: column.timestamptz("transfer_checked_at"),
		screeningResult: column.string("screening_result", { length: 32 }),
		screenedAt: column.timestamptz("screened_at"),
		payerType: column.string("payer_type", { length: 32 }),
		payerIdentifier: column.string("payer_identifier", { length: 255 }),
		payerHash: column.string("payer_hash", { length: 64 }),
		payerRemovedAt: column.timestamptz("payer_removed_at"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		refundsCurrencyCheck: check(
			"refunds_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
		refundsPaymentIntentIdxIndex: index("refunds_payment_intent_idx").on(
			table.paymentIntentId,
		),
		refundsCustomerIdxIndex: index("refunds_customer_idx").on(
			table.customerId,
			table.createdAt,
		),
		refundsStatusIdxIndex: index("refunds_status_idx").on(
			table.status,
			table.createdAt,
		),
		refundsIdempotencyKeyIdxUnique: unique("refunds_idempotency_key_idx")
			.on(table.idempotencyKey)
			.when(table.idempotencyKey.isNotNull()),
		refundsReferenceIdxUnique: unique("refunds_reference_idx")
			.on(table.reference)
			.when(table.reference.isNotNull()),
		refundsProviderReferenceIdxUnique: unique("refunds_provider_reference_idx")
			.on(table.providerReference)
			.when(table.providerReference.isNotNull()),
		refundsExternalReversalReferenceIdxUnique: unique(
			"refunds_external_reversal_reference_idx",
		)
			.on(table.providerReference)
			.when(table.reason.eq("EXTERNAL_REVERSAL")),
		refundsInFlightIdxUnique: unique("refunds_in_flight_idx")
			.on(table.paymentIntentId)
			.when(table.status.in(["PENDING", "PROCESSING"])),
		refundsProviderReceiptIdxUnique: unique("refunds_provider_receipt_idx")
			.on(table.provider, table.network, table.providerReceipt)
			.when(table.status.notIn(["FAILED", "CANCELED"])),
		refundsAmountCheck: positive("refunds_amount_check", table.amount),
		refundsSucceededAtCheck: requiredWhen("refunds_succeeded_at_check", {
			when: table.status.eq("SUCCEEDED"),
			require: table.succeededAt,
		}),
		refundsFailedAtCheck: requiredWhen("refunds_failed_at_check", {
			when: table.status.eq("FAILED"),
			require: table.failedAt,
		}),
		refundsCanceledAtCheck: requiredWhen("refunds_canceled_at_check", {
			when: table.status.eq("CANCELED"),
			require: table.canceledAt,
		}),
		refundsPaymentIntentIdPaymentIntentsIdFk0ForeignKey: foreignKey(
			"refunds_payment_intent_id_payment_intents_id_fk_0",
		)
			.columns(table.paymentIntentId)
			.references((schema) => schema.paymentIntentSchema!.id!)
			.onDelete("restrict"),
		refundsTransactionIdTransactionsIdFk1ForeignKey: foreignKey(
			"refunds_transaction_id_transactions_id_fk_1",
		)
			.columns(table.transactionId)
			.references((schema) => schema.transactionSchema!.id!)
			.onDelete("set_null"),
		refundsCustomerIdCustomersIdFk2ForeignKey: foreignKey(
			"refunds_customer_id_customers_id_fk_2",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
		refundsSucceededFreeze: freezeWhen(table.status, ["SUCCEEDED"], {
			writable: [
				table.payerType,
				table.payerIdentifier,
				table.payerHash,
				table.payerRemovedAt,
				table.updatedAt,
			],
		}),
		refundsTestClockIdxIndex: index("refunds_test_clock_idx").on(
			table.testClockId,
		),
		refundsTestClockIdTestClocksIdFk0ForeignKey: foreignKey(
			"refunds_test_clock_id_test_clocks_id_fk_0",
		)
			.columns(table.testClockId)
			.references((schema) => schema.testClockSchema!.id!)
			.onDelete("restrict"),
		refundsPayerRetentionIdx: index("refund_payer_retention_idx").on(
			table.payerType,
			table.payerRemovedAt,
			table.updatedAt,
		),
	}),
);
