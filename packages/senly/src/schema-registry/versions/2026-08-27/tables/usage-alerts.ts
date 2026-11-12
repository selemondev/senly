import {
	check,
	column,
	defineTable,
	foreignKey,
	index,
	or,
} from "@senly/schema";

export const usageAlertSchema = defineTable(
	"usage_alerts",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		customerId: column.uuid("customer_id").notNull(),
		meterId: column.uuid("meter_id"),
		subscriptionItemId: column.uuid("subscription_item_id"),
		usageLimit: column.integer("usage_limit"),
		thresholds: column.json("thresholds").default([]).notNull(),
		channels: column.json("channels").default([]).notNull(),
		stopAtLimit: column.boolean("stop_at_limit").default(false).notNull(),
		metadata: column.json("metadata"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		usageAlertsCustomerMeterIdx: index("usage_alerts_customer_meter_idx").on(
			table.customerId,
			table.meterId,
		),
		usageAlertsSubscriptionItemIdx: index(
			"usage_alerts_subscription_item_idx",
		).on(table.subscriptionItemId),
		usageAlertsUsageLimitCheck: check(
			"usage_alerts_usage_limit_check",
			or(table.usageLimit.isNull(), table.usageLimit.gt(0)),
		),
		usageAlertsStopAtLimitCheck: check(
			"usage_alerts_stop_at_limit_check",
			or(table.stopAtLimit.eq(false), table.usageLimit.isNotNull()),
		),
		usageAlertsScopeCheck: check(
			"usage_alerts_scope_check",
			or(table.meterId.isNotNull(), table.subscriptionItemId.isNotNull()),
		),
		usageAlertsCustomerFk: foreignKey("usage_alerts_customer_fk")
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
		usageAlertsMeterFk: foreignKey("usage_alerts_meter_fk")
			.columns(table.meterId)
			.references((schema) => schema.meterSchema!.id!)
			.onDelete("restrict"),
		usageAlertsSubscriptionItemFk: foreignKey(
			"usage_alerts_subscription_item_fk",
		)
			.columns(table.subscriptionItemId)
			.references((schema) => schema.subscriptionItemSchema!.id!)
			.onDelete("cascade"),
	}),
);
