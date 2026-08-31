/**
 * Version snapshot: 2026-08-27
 * Table: usage_events
 *
 * Source of truth for `usageEventSchema` at the pre-production 2026-08-27 baseline.
 */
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
		usageEventsCustomerIdIdxIndex: index("usage_events_customer_id_idx").on(
			table.customerId,
		),
		usageEventsIdempotencyKeyIdxUnique: unique(
			"usage_events_idempotency_key_idx",
		)
			.on(table.idempotencyKey)
			.when(table.idempotencyKey.isNotNull()),
		usageEventsCustomerIdCustomersIdFk0ForeignKey: foreignKey(
			"usage_events_customer_id_customers_id_fk_0",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("set_null"),
	}),
);
