/**
 * Version snapshot: 2026-08-27
 * Table: discount_redemptions
 *
 * Source of truth for `discountRedemptionSchema` at the pre-production 2026-08-27 baseline.
 */
import { column, defineTable, foreignKey, index } from "@senly/schema";

export const discountRedemptionSchema = defineTable(
	"discount_redemptions",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		discountId: column.uuid("discount_id").notNull(),
		customerId: column.uuid("customer_id").notNull(),
		invoiceId: column.uuid("invoice_id"),
		subscriptionId: column.uuid("subscription_id"),
		discountAmount: column.integer("discount_amount").notNull(),
		currency: column
			.enum("currency", ["KES"] as const, { enumName: "currency_type" })
			.default("KES")
			.notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		discountRedemptionsDiscountIdxIndex: index(
			"discount_redemptions_discount_idx",
		).on(table.discountId),
		discountRedemptionsCustomerIdxIndex: index(
			"discount_redemptions_customer_idx",
		).on(table.customerId),
		discountRedemptionsDiscountCustomerIdxIndex: index(
			"discount_redemptions_discount_customer_idx",
		).on(table.discountId, table.customerId),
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
