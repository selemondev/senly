/**
 * Version snapshot: 2026-08-27
 * Table: checkout_session_line_items
 *
 * Source of truth for `checkoutSessionLineItemSchema` at the pre-production 2026-08-27 baseline.
 */
import {
	column,
	defineTable,
	foreignKey,
	index,
	positive,
} from "@senly/schema";

export const checkoutSessionLineItemSchema = defineTable(
	"checkout_session_line_items",
	{
		id: column.bigint("id").primaryKey().autoIncrement(),
		sessionId: column.uuid("session_id").notNull(),
		priceId: column.uuid("price_id").notNull(),
		quantity: column.integer("quantity").default(1).notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		checkoutSessionLineItemSessionIdxIndex: index(
			"checkout_session_line_item_session_idx",
		).on(table.sessionId),
		checkoutSessionLineItemPriceIdxIndex: index(
			"checkout_session_line_item_price_idx",
		).on(table.priceId),
		checkoutSessionLineItemQuantityCheck: positive(
			"checkout_session_line_item_quantity_check",
			table.quantity,
		),
		checkoutSessionLineItemsSessionIdCheckoutSessionsIdFk0ForeignKey:
			foreignKey("checkout_session_line_items_session_id_fk")
				.columns(table.sessionId)
				.references((schema) => schema.checkoutSessionSchema!.id!)
				.onDelete("cascade"),
		checkoutSessionLineItemsPriceIdPricesIdFk1ForeignKey: foreignKey(
			"checkout_session_line_items_price_id_prices_id_fk_1",
		)
			.columns(table.priceId)
			.references((schema) => schema.priceSchema!.id!)
			.onDelete("restrict"),
	}),
);
