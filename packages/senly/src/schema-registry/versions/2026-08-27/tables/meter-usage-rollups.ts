import { column, defineTable, foreignKey, unique } from "@senly/schema";

export const meterUsageRollupSchema = defineTable(
	"meter_usage_rollups",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		meterId: column.uuid("meter_id").notNull(),
		customerId: column.uuid("customer_id").notNull(),
		bucketStart: column.timestamptz("bucket_start").notNull(),
		eventCount: column.bigint("event_count").default(0n).notNull(),
		valueCount: column.bigint("value_count").default(0n).notNull(),
		valueSum: column.bigint("value_sum").default(0n).notNull(),
		minValue: column.bigint("min_value"),
		maxValue: column.bigint("max_value"),
		lastValue: column.bigint("last_value"),
		lastTimestamp: column.timestamptz("last_timestamp"),
		lastEventId: column.uuid("last_event_id"),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		meterUsageRollupsBucketUnique: unique("meter_usage_rollups_bucket_idx").on(
			table.meterId,
			table.customerId,
			table.bucketStart,
		),
		meterUsageRollupsMeterFk: foreignKey("meter_usage_rollups_meter_fk")
			.columns(table.meterId)
			.references((schema) => schema.meterSchema!.id!)
			.onDelete("cascade"),
		meterUsageRollupsCustomerFk: foreignKey("meter_usage_rollups_customer_fk")
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("cascade"),
	}),
);
