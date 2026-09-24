/**
 * Version snapshot: 2026-08-27
 * Table: discount_customers
 *
 * Source of truth for `discountCustomerSchema` at the pre-production 2026-08-27 baseline.
 */
import { column, defineTable, foreignKey, unique } from "@senly/schema";

export const discountCustomerSchema = defineTable(
	"discount_customers",
	{
		id: column.bigint("id").primaryKey().autoIncrement(),
		discountId: column.uuid("discount_id").notNull(),
		customerId: column.uuid("customer_id").notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		discountCustomersDiscountCustomerIdxUnique: unique(
			"discount_customers_discount_customer_idx",
		).on(table.discountId, table.customerId),
		discountCustomersDiscountIdDiscountsIdFk0ForeignKey: foreignKey(
			"discount_customers_discount_id_discounts_id_fk_0",
		)
			.columns(table.discountId)
			.references((schema) => schema.discountSchema!.id!)
			.onDelete("cascade"),
		discountCustomersCustomerIdCustomersIdFk1ForeignKey: foreignKey(
			"discount_customers_customer_id_customers_id_fk_1",
		)
			.columns(table.customerId)
			.references((schema) => schema.customerSchema!.id!)
			.onDelete("cascade"),
	}),
);
