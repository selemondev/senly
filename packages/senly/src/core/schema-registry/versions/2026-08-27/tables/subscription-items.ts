/**
 * Version snapshot: 2026-08-27
 * Table: subscription_items
 *
 * Source of truth for `subscriptionItemSchema` at the pre-production 2026-08-27 baseline.
 */
import {
	column,
	defineTable,
	foreignKey,
	index,
	positive,
} from "@senly/schema";

export const subscriptionItemSchema = defineTable(
	"subscription_items",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		subscriptionId: column.uuid("subscription_id").notNull(),
		priceId: column.uuid("price_id").notNull(),
		quantity: column.integer("quantity").default(1).notNull(),
		metadata: column.json("metadata"),
		meterId: column.uuid("meter_id"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column.timestamptz("updated_at").notNull().runtimeOnUpdateNow(),
	},
	(table) => ({
		subscriptionItemSubscriptionIdxIndex: index(
			"subscription_item_subscription_idx",
		).on(table.subscriptionId),
		subscriptionItemPriceIdxIndex: index("subscription_item_price_idx").on(
			table.priceId,
		),
		subscriptionItemsQuantityCheck: positive(
			"subscription_items_quantity_check",
			table.quantity,
		),
		subscriptionItemsSubscriptionIdSubscriptionsIdFk0ForeignKey: foreignKey(
			"subscription_items_subscription_id_subscriptions_id_fk_0",
		)
			.columns(table.subscriptionId)
			.references((schema) => schema.subscriptionSchema!.id!)
			.onDelete("cascade"),
		subscriptionItemsPriceIdPricesIdFk1ForeignKey: foreignKey(
			"subscription_items_price_id_prices_id_fk_1",
		)
			.columns(table.priceId)
			.references((schema) => schema.priceSchema!.id!)
			.onDelete("restrict"),
		subscriptionItemsMeterIdMetersIdFk2ForeignKey: foreignKey(
			"subscription_items_meter_id_meters_id_fk_2",
		)
			.columns(table.meterId)
			.references((schema) => schema.meterSchema!.id!)
			.onDelete("restrict"),
	}),
);
