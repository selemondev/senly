import {
	check,
	column,
	defineTable,
	foreignKey,
	index,
	nonNegative,
} from "@senly/schema";

export const invoiceLineItemSchema = defineTable(
	"invoice_line_items",
	{
		id: column.bigint("id").primaryKey().autoIncrement(),
		invoiceId: column.uuid("invoice_id").notNull(),
		subscriptionItemId: column.uuid("subscription_item_id"),
		priceId: column.uuid("price_id"),
		meterId: column.uuid("meter_id"),
		discountId: column.uuid("discount_id"),
		description: column.text("description").notNull(),
		quantity: column.bigint("quantity").notNull(),
		unitAmount: column.bigint("unit_amount").notNull(),
		amount: column.bigint("amount").notNull(),
		discountAmount: column.bigint("discount_amount").default(0n).notNull(),
		taxAmount: column.bigint("tax_amount").default(0n).notNull(),
		currency: column.string("currency", { length: 3 }).notNull(),
		periodStart: column.timestamptz("period_start"),
		periodEnd: column.timestamptz("period_end"),
		metadata: column.json("metadata"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		invoiceLineItemsCurrencyCheck: check(
			"invoice_line_items_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
		invoiceLineItemsInvoiceIdxIndex: index("invoice_line_items_invoice_idx").on(
			table.invoiceId,
		),
		invoiceLineItemsSubscriptionItemIdxIndex: index(
			"invoice_line_items_subscription_item_idx",
		).on(table.subscriptionItemId),
		invoiceLineItemsPriceIdxIndex: index("invoice_line_items_price_idx").on(
			table.priceId,
		),
		invoiceLineItemsQuantityCheck: nonNegative(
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
		invoiceLineItemsMeterIdMetersIdFk4ForeignKey: foreignKey(
			"invoice_line_items_meter_id_meters_id_fk_4",
		)
			.columns(table.meterId)
			.references((schema) => schema.meterSchema!.id!)
			.onDelete("set_null"),
	}),
);
