/**
 * Version snapshot: 2026-08-27
 * Table: discount_products
 *
 * Source of truth for `discountProductSchema` at the pre-production 2026-08-27 baseline.
 */
import { column, defineTable, foreignKey, unique } from "@senly/schema";

export const discountProductSchema = defineTable(
	"discount_products",
	{
		id: column.bigint("id").primaryKey().autoIncrement(),
		discountId: column.uuid("discount_id").notNull(),
		productId: column.uuid("product_id").notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		discountProductsDiscountProductIdxUnique: unique(
			"discount_products_discount_product_idx",
		).on(table.discountId, table.productId),
		discountProductsDiscountIdDiscountsIdFk0ForeignKey: foreignKey(
			"discount_products_discount_id_discounts_id_fk_0",
		)
			.columns(table.discountId)
			.references((schema) => schema.discountSchema!.id!)
			.onDelete("cascade"),
		discountProductsProductIdProductsIdFk1ForeignKey: foreignKey(
			"discount_products_product_id_products_id_fk_1",
		)
			.columns(table.productId)
			.references((schema) => schema.productSchema!.id!)
			.onDelete("cascade"),
	}),
);
