import {
	column,
	defineTable,
	foreignKey,
	index,
	nonNegative,
	unique,
} from "@senly/schema";

export const entitlementOverrideSchema = defineTable(
	"entitlement_overrides",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		subscriptionId: column.uuid("subscription_id").notNull(),
		customerId: column.uuid("customer_id").notNull(),
		entitlementKey: column.string("entitlement_key", { length: 255 }).notNull(),
		limitValue: column.integer("limit_value").notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		entitlementOverridesCustomerIdxIndex: index(
			"entitlement_overrides_customer_idx",
		).on(table.customerId),
		entitlementOverridesSubscriptionKeyIdxUnique: unique(
			"entitlement_overrides_subscription_key_idx",
		).on(table.subscriptionId, table.entitlementKey),
		entitlementOverridesLimitValueCheck: nonNegative(
			"entitlement_overrides_limit_value_check",
			table.limitValue,
		),
		entitlementOverridesSubscriptionIdFk: foreignKey(
			"entitlement_overrides_subscription_id_fk",
		)
			.columns(table.subscriptionId)
			.references((schema) => schema.subscriptionSchema!.id!)
			.onDelete("cascade"),
		entitlementOverridesCustomerIdFk: foreignKey(
			"entitlement_overrides_customer_id_fk",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
	}),
);
