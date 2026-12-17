import {
	column,
	defineTable,
	foreignKey,
	nonNegative,
	unique,
} from "@senly/schema";

export const limitUsageCounterSchema = defineTable(
	"limit_usage_counters",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		customerId: column.uuid("customer_id").notNull(),
		counterKey: column.string("counter_key", { length: 255 }).notNull(),
		used: column.integer("used").notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		limitUsageCountersCustomerKeyIdxUnique: unique(
			"limit_usage_counters_customer_key_idx",
		).on(table.customerId, table.counterKey),
		limitUsageCountersUsedCheck: nonNegative(
			"limit_usage_counters_used_check",
			table.used,
		),
		limitUsageCountersCustomerIdFk: foreignKey(
			"limit_usage_counters_customer_id_fk",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
	}),
);
