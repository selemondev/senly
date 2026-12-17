import {
	column,
	defineTable,
	foreignKey,
	nonNegative,
	unique,
} from "@senly/schema";

export const limitUsageChangeSchema = defineTable(
	"limit_usage_changes",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		customerId: column.uuid("customer_id").notNull(),
		counterKey: column.string("counter_key", { length: 255 }).notNull(),
		idempotencyKey: column.string("idempotency_key", { length: 255 }).notNull(),
		operation: column
			.enum("operation", ["add", "set"] as const, {
				enumName: "limit_usage_operation",
			})
			.notNull(),
		amount: column.integer("amount").notNull(),
		usedAfter: column.integer("used_after").notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		limitUsageChangesCustomerIdempotencyIdxUnique: unique(
			"limit_usage_changes_customer_idempotency_idx",
		).on(table.customerId, table.idempotencyKey),
		limitUsageChangesUsedAfterCheck: nonNegative(
			"limit_usage_changes_used_after_check",
			table.usedAfter,
		),
		limitUsageChangesCustomerIdFk: foreignKey(
			"limit_usage_changes_customer_id_fk",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
	}),
);
