import { column, defineTable, index, undeletable, unique } from "@senly/schema";

export const eventSchema = defineTable(
	"events",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		type: column.string("type", { length: 255 }).notNull(),
		data: column.json("data").notNull(),
		objectType: column.string("object_type", { length: 50 }),
		objectId: column.string("object_id", { length: 255 }),
		sequence: column.integer("sequence"),
		apiVersion: column.string("api_version", { length: 20 }).notNull(),
		idempotencyKey: column.string("idempotency_key", { length: 255 }).notNull(),
		deliveryCount: column.integer("delivery_count").default(0).notNull(),
		lastDeliveredAt: column.timestamptz("last_delivered_at"),
		lastDeliveryStatus: column.string("last_delivery_status", { length: 50 }),
		successfulDeliveries: column
			.integer("successful_deliveries")
			.default(0)
			.notNull(),
		failedDeliveries: column.integer("failed_deliveries").default(0).notNull(),
		requestId: column.string("request_id", { length: 255 }),
		dataRedactedAt: column.timestamptz("data_redacted_at"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		eventsTypeIdxIndex: index("events_type_idx").on(table.type),
		eventsTypeCreatedIdxIndex: index("events_type_created_idx").on(
			table.type,
			table.createdAt,
			table.id,
		),
		eventsObjectIdxIndex: index("events_object_idx").on(
			table.objectType,
			table.objectId,
		),
		eventsObjectSequenceIdxUnique: unique("events_object_sequence_idx")
			.on(table.objectType, table.objectId, table.sequence)
			.when(table.sequence.isNotNull()),
		eventsCreatedAtIdxIndex: index("events_created_at_idx").on(table.createdAt),
		eventsRedactionIdxIndex: index("events_redaction_idx").on(
			table.dataRedactedAt,
			table.createdAt,
		),
		eventsIdempotencyKeyIdxUnique: unique("events_idempotency_key_idx")
			.on(table.idempotencyKey)
			.when(table.idempotencyKey.isNotNull()),
		eventsUndeletable: undeletable(),
	}),
);
