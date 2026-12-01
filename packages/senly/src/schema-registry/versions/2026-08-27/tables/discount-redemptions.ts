import { check, column, defineTable, foreignKey, index } from "@senly/schema";

export const discountRedemptionSchema = defineTable(
	"discount_redemptions",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		discountId: column.uuid("discount_id").notNull(),
		customerId: column.uuid("customer_id").notNull(),
		invoiceId: column.uuid("invoice_id"),
		subscriptionId: column.uuid("subscription_id"),
		discountCodeId: column.uuid("discount_code_id"),
		discountAmount: column.bigint("discount_amount").notNull(),
		currency: column.string("currency", { length: 3 }).notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		discountRedemptionsCurrencyCheck: check(
			"discount_redemptions_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
		discountRedemptionsDiscountIdxIndex: index(
			"discount_redemptions_discount_idx",
		).on(table.discountId),
		discountRedemptionsCustomerIdxIndex: index(
			"discount_redemptions_customer_idx",
		).on(table.customerId),
		discountRedemptionsDiscountCustomerIdxIndex: index(
			"discount_redemptions_discount_customer_idx",
		).on(table.discountId, table.customerId),
		discountRedemptionsSubscriptionIdxIndex: index(
			"discount_redemptions_subscription_idx",
		).on(table.subscriptionId),
		discountRedemptionsDiscountIdDiscountsIdFk0ForeignKey: foreignKey(
			"discount_redemptions_discount_id_discounts_id_fk_0",
		)
			.columns(table.discountId)
			.references((schema) => schema.discountSchema!.id!)
			.onDelete("restrict"),
		discountRedemptionsCustomerIdCustomersIdFk1ForeignKey: foreignKey(
			"discount_redemptions_customer_id_customers_id_fk_1",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("restrict"),
		discountRedemptionsDiscountCodeIdxIndex: index(
			"discount_redemptions_discount_code_idx",
		).on(table.discountCodeId),
		discountRedemptionsDiscountCodeFk: foreignKey(
			"discount_redemptions_discount_code_fk",
		)
			.columns(table.discountCodeId)
			.references((schema) => schema.discountCodeSchema!.id!)
			.onDelete("restrict"),
		discountRedemptionsInvoiceIdInvoicesIdFk2ForeignKey: foreignKey(
			"discount_redemptions_invoice_id_invoices_id_fk_2",
		)
			.columns(table.invoiceId)
			.references((schema) => schema.invoiceSchema!.id!)
			.onDelete("set_null"),
		discountRedemptionsSubscriptionIdSubscriptionsIdFk3ForeignKey: foreignKey(
			"discount_redemptions_subscription_id_subscriptions_id_fk_3",
		)
			.columns(table.subscriptionId)
			.references((schema) => schema.subscriptionSchema!.id!)
			.onDelete("set_null"),
	}),
);
