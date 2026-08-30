/**
 * Version snapshot: 2026-08-27
 * Table: invoice_line_items
 *
 * Source of truth for `invoiceLineItemSchema` at the pre-production 2026-08-27 baseline.
 */
import {
	column,
	defineTable,
	foreignKey,
	index,
	positive,
} from "@senly/schema";

export const invoiceLineItemSchema = defineTable(
	"invoice_line_items",
	{
		id: column.bigint("id").primaryKey().autoIncrement(),
		invoiceId: column.uuid("invoice_id").notNull(),
		subscriptionItemId: column.uuid("subscription_item_id"),
		priceId: column.uuid("price_id"),
		discountId: column.uuid("discount_id"),
		description: column.text("description").notNull(),
		quantity: column.integer("quantity").notNull(),
		unitAmount: column.integer("unit_amount").notNull(),
		amount: column.integer("amount").notNull(),
		discountAmount: column.integer("discount_amount").default(0).notNull(),
		taxAmount: column.integer("tax_amount").default(0).notNull(),
		currency: column
			.enum("currency", ["KES"] as const, { enumName: "currency_type" })
			.default("KES")
			.notNull(),
		periodStart: column.timestamptz("period_start"),
		periodEnd: column.timestamptz("period_end"),
		metadata: column.json("metadata"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		invoiceLineItemsInvoiceIdxIndex: index("invoice_line_items_invoice_idx").on(
			table.invoiceId,
		),
		invoiceLineItemsSubscriptionItemIdxIndex: index(
			"invoice_line_items_subscription_item_idx",
		).on(table.subscriptionItemId),
		invoiceLineItemsPriceIdxIndex: index("invoice_line_items_price_idx").on(
			table.priceId,
		),
		invoiceLineItemsQuantityCheck: positive(
			"invoice_line_items_quantity_check",
			table.quantity,
		),
		invoiceLineItemsInvoiceIdInvoicesIdFk0ForeignKey: foreignKey(
			"invoice_line_items_invoice_id_invoices_id_fk_0",
		)
			.columns(table.invoiceId)
			.references((schema) => schema.invoiceSchema!.id!)
			.onDelete("restrict"),
		invoiceLineItemsSubscriptionItemIdSubscriptionItemsIdFk1ForeignKey:
			foreignKey("invoice_line_items_subscription_item_id_fk")
				.columns(table.subscriptionItemId)
				.references((schema) => schema.subscriptionItemSchema!.id!)
				.onDelete("set_null"),
		invoiceLineItemsPriceIdPricesIdFk2ForeignKey: foreignKey(
			"invoice_line_items_price_id_prices_id_fk_2",
		)
			.columns(table.priceId)
			.references((schema) => schema.priceSchema!.id!)
			.onDelete("set_null"),
		invoiceLineItemsDiscountIdDiscountsIdFk3ForeignKey: foreignKey(
			"invoice_line_items_discount_id_discounts_id_fk_3",
		)
			.columns(table.discountId)
			.references((schema) => schema.discountSchema!.id!)
			.onDelete("set_null"),
	}),
);
