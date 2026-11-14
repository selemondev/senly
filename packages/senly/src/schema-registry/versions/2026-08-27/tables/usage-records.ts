import {
	column,
	defineTable,
	foreignKey,
	index,
	nonNegative,
	unique,
} from "@senly/schema";

export const usageRecordSchema = defineTable(
	"usage_records",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		subscriptionId: column.uuid("subscription_id").notNull(),
		subscriptionItemId: column.uuid("subscription_item_id").notNull(),
		priceId: column.uuid("price_id").notNull(),
		quantity: column.integer("quantity").notNull(),
		recordedAt: column.timestamptz("recorded_at").notNull(),
		idempotencyKey: column.string("idempotency_key", { length: 255 }).notNull(),
		metadata: column.json("metadata"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		canceledAt: column.timestamptz("canceled_at"),
	},
	(table) => ({
		usageRecordsSubscriptionIdxIndex: index(
			"usage_records_subscription_idx",
		).on(table.subscriptionId, table.recordedAt),
		usageRecordsIdempotencyKeyIdxUnique: unique(
			"usage_records_idempotency_key_idx",
		)
			.on(table.idempotencyKey)
			.when(table.idempotencyKey.isNotNull()),
		usageRecordsSubscriptionItemIdxIndex: index(
			"usage_records_subscription_item_idx",
		).on(table.subscriptionItemId, table.recordedAt),
		usageRecordsRecordedAtIdxIndex: index("usage_records_recorded_at_idx").on(
			table.recordedAt,
		),
		usageRecordsQuantityCheck: nonNegative(
			"usage_records_quantity_check",
			table.quantity,
		),
		usageRecordsSubscriptionIdSubscriptionsIdFk0ForeignKey: foreignKey(
			"usage_records_subscription_id_subscriptions_id_fk_0",
		)
			.columns(table.subscriptionId)
			.references((schema) => schema.subscriptionSchema!.id!)
			.onDelete("restrict"),
		usageRecordsSubscriptionItemIdSubscriptionItemsIdFk1ForeignKey: foreignKey(
			"usage_records_subscription_item_id_subscription_items_id_fk_1",
		)
			.columns(table.subscriptionItemId)
			.references((schema) => schema.subscriptionItemSchema!.id!)
			.onDelete("restrict"),
		usageRecordsPriceIdPricesIdFk2ForeignKey: foreignKey(
			"usage_records_price_id_prices_id_fk_2",
		)
			.columns(table.priceId)
			.references((schema) => schema.priceSchema!.id!)
			.onDelete("restrict"),
	}),
);
