import {
	check,
	column,
	defineTable,
	foreignKey,
	index,
	nonNegative,
} from "@senly/schema";

export const providerCallbackSchema = defineTable(
	"provider_callbacks",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		provider: column.string("provider", { length: 50 }).notNull(),
		route: column.string("route", { length: 255 }).notNull(),
		kind: column.string("kind", { length: 50 }).default("unknown").notNull(),
		sourceIp: column.string("source_ip", { length: 64 }),
		headers: column.json("headers").notNull(),
		tokenPresent: column.boolean("token_present").default(false).notNull(),
		body: column.json("body"),
		bodyBytes: column.integer("body_bytes").default(0).notNull(),
		bodySha256: column.string("body_sha256", { length: 64 }),
		bodyTruncated: column.boolean("body_truncated").default(false).notNull(),
		httpStatus: column.integer("http_status"),
		responseBody: column.json("response_body"),
		outcome: column
			.enum(
				"outcome",
				[
					"received",
					"processed",
					"duplicate",
					"unmatched",
					"refused",
					"dropped",
					"failed",
					"interim_result",
				] as const,
				{ enumName: "provider_callback_outcome" },
			)
			.default("received")
			.notNull(),
		outcomeCode: column.string("outcome_code", { length: 100 }),
		providerCode: column.string("provider_code", { length: 20 }),
		providerReference: column.string("provider_reference", { length: 255 }),
		receiptNumber: column.string("receipt_number", { length: 64 }),
		amount: column.bigint("amount"),
		paymentIntentId: column.uuid("payment_intent_id"),
		refundId: column.uuid("refund_id"),
		paymentReceiptId: column.uuid("payment_receipt_id"),
		providerEventRecordId: column.uuid("provider_event_record_id"),
		durationMs: column.integer("duration_ms"),
		currency: column.string("currency", { length: 3 }).notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		processedAt: column.timestamptz("processed_at"),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		providerCallbacksCurrencyCheck: check(
			"provider_callbacks_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
		providerCallbacksCreatedAtIdxIndex: index(
			"provider_callbacks_created_at_idx",
		).on(table.createdAt),
		providerCallbacksOutcomeIdxIndex: index(
			"provider_callbacks_outcome_idx",
		).on(table.outcome, table.createdAt),
		providerCallbacksProviderReferenceIdxIndex: index(
			"provider_callbacks_provider_reference_idx",
		).on(table.providerReference),
		providerCallbacksPaymentIntentIdxIndex: index(
			"provider_callbacks_payment_intent_idx",
		).on(table.paymentIntentId),
		providerCallbacksReceiptNumberIdxIndex: index(
			"provider_callbacks_receipt_number_idx",
		).on(table.receiptNumber),
		providerCallbacksPaymentReceiptIdxIndex: index(
			"provider_callbacks_payment_receipt_idx",
		).on(table.paymentReceiptId),
		providerCallbacksRefundIdxIndex: index("provider_callbacks_refund_idx").on(
			table.refundId,
		),
		providerCallbacksEventRecordIdxIndex: index(
			"provider_callbacks_event_record_idx",
		).on(table.providerEventRecordId),
		providerCallbacksBodyBytesCheck: nonNegative(
			"provider_callbacks_body_bytes_check",
			table.bodyBytes,
		),
		providerCallbacksPaymentIntentIdPaymentIntentsIdFk0ForeignKey: foreignKey(
			"provider_callbacks_payment_intent_id_payment_intents_id_fk_0",
		)
			.columns(table.paymentIntentId)
			.references((schema) => schema.paymentIntentSchema!.id!)
			.onDelete("set_null"),
		providerCallbacksRefundIdRefundsIdFk1ForeignKey: foreignKey(
			"provider_callbacks_refund_id_refunds_id_fk_1",
		)
			.columns(table.refundId)
			.references((schema) => schema.refundSchema!.id!)
			.onDelete("set_null"),
		providerCallbacksPaymentReceiptIdPaymentReceiptsIdFk2ForeignKey: foreignKey(
			"provider_callbacks_payment_receipt_id_payment_receipts_id_fk_2",
		)
			.columns(table.paymentReceiptId)
			.references((schema) => schema.paymentReceiptSchema!.id!)
			.onDelete("set_null"),
		providerCallbacksProviderEventRecordIdFk3ForeignKey: foreignKey(
			"provider_callbacks_provider_event_record_id_fk_3",
		)
			.columns(table.providerEventRecordId)
			.references((schema) => schema.providerEventRecordSchema!.id!)
			.onDelete("set_null"),
	}),
);
