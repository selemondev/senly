import { column, defineTable, foreignKey, index, unique } from "@senly/schema";

export const usageEventSchema = defineTable(
	"usage_events",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		externalCustomerId: column
			.string("external_customer_id", { length: 255 })
			.notNull(),
		customerId: column.uuid("customer_id"),
		name: column.string("name", { length: 255 }).notNull(),
		properties: column.json("properties").default({}).notNull(),
		idempotencyKey: column.string("idempotency_key", { length: 255 }).notNull(),
		timestamp: column.timestamptz("timestamp").notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		canceledAt: column.timestamptz("canceled_at"),
	},
	(table) => ({
		usageEventsCustomerNameIdxIndex: index("usage_events_customer_name_idx").on(
			table.externalCustomerId,
			table.name,
			table.timestamp,
		),
		usageEventsNameTimestampIdxIndex: index(
			"usage_events_name_timestamp_idx",
		).on(table.name, table.timestamp),
		usageEventsTimestampIdIdxIndex: index("usage_events_timestamp_id_idx").on(
			table.timestamp,
			table.id,
		),
		usageEventsCustomerIdIdxIndex: index("usage_events_customer_id_idx").on(
			table.customerId,
		),
		usageEventsCustomerIdNameTimestampIdxIndex: index(
			"usage_events_customer_id_name_timestamp_idx",
		).on(table.customerId, table.name, table.timestamp),
		usageEventsCustomerIdempotencyKeyIdxUnique: unique(
			"usage_events_customer_idempotency_key_idx",
		)
			.on(table.customerId, table.name, table.idempotencyKey)
			.when(table.idempotencyKey.isNotNull()),
		usageEventsCustomerIdCustomersIdFk0ForeignKey: foreignKey(
			"usage_events_customer_id_customers_id_fk_0",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("set_null"),
	}),
);
