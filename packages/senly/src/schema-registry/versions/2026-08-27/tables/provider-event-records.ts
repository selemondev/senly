import {
	column,
	defineTable,
	foreignKey,
	index,
	undeletable,
	unique,
} from "@senly/schema";

export const providerEventRecordSchema = defineTable(
	"provider_event_records",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		provider: column.string("provider", { length: 50 }).notNull(),
		providerAccountId: column
			.string("provider_account_id", { length: 255 })
			.notNull(),
		eventId: column.string("event_id", { length: 255 }).notNull(),
		eventType: column.string("event_type", { length: 100 }).notNull(),
		paymentIntentId: column.uuid("payment_intent_id"),
		checkoutSessionId: column.uuid("checkout_session_id"),
		rawPayload: column.text("raw_payload").notNull(),
		providerReceiptNumber: column.string("provider_receipt_number", {
			length: 64,
		}),
		payloadHash: column.string("payload_hash", { length: 128 }).notNull(),
		status: column.string("status", { length: 20 }).notNull(),
		processedAt: column.timestamptz("processed_at"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		providerEventRecordsPaymentIntentIdxIndex: index(
			"provider_event_records_payment_intent_idx",
		).on(table.paymentIntentId),
		providerEventRecordsStatusIdxIndex: index(
			"provider_event_records_status_idx",
		).on(table.status),
		providerEventRecordsStkReceiptIdxIndex: index(
			"provider_event_records_stk_receipt_idx",
		).on(table.eventType, table.providerReceiptNumber),
		providerEventRecordsCheckoutSessionIdxIndex: index(
			"provider_event_records_checkout_session_idx",
		).on(table.checkoutSessionId),
		providerEventRecordsProviderEventIdxUnique: unique(
			"provider_event_records_provider_event_idx",
		).on(table.provider, table.providerAccountId, table.eventId),
		providerEventRecordsPaymentIntentIdPaymentIntentsIdFk0ForeignKey:
			foreignKey("provider_event_records_payment_intent_id_fk")
				.columns(table.paymentIntentId)
				.references((schema) => schema.paymentIntentSchema!.id!)
				.onDelete("restrict"),
		providerEventRecordsCheckoutSessionIdCheckoutSessionsIdFk1ForeignKey:
			foreignKey("provider_event_records_checkout_session_id_fk")
				.columns(table.checkoutSessionId)
				.references((schema) => schema.checkoutSessionSchema!.id!)
				.onDelete("restrict"),
		providerEventRecordsUndeletable: undeletable(),
	}),
);
