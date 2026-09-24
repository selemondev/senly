/**
 * Version snapshot: 2026-08-27
 * Table: discount_prices
 *
 * Source of truth for `discountPriceSchema` at the pre-production 2026-08-27 baseline.
 */
import { column, defineTable, foreignKey, unique } from "@senly/schema";

export const discountPriceSchema = defineTable(
	"discount_prices",
	{
		id: column.bigint("id").primaryKey().autoIncrement(),
		discountId: column.uuid("discount_id").notNull(),
		priceId: column.uuid("price_id").notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		discountPricesDiscountPriceIdxUnique: unique(
			"discount_prices_discount_price_idx",
		).on(table.discountId, table.priceId),
		discountPricesDiscountIdDiscountsIdFk0ForeignKey: foreignKey(
			"discount_prices_discount_id_discounts_id_fk_0",
		)
			.columns(table.discountId)
			.references((schema) => schema.discountSchema!.id!)
			.onDelete("cascade"),
		discountPricesPriceIdPricesIdFk1ForeignKey: foreignKey(
			"discount_prices_price_id_prices_id_fk_1",
		)
			.columns(table.priceId)
			.references((schema) => schema.priceSchema!.id!)
			.onDelete("cascade"),
	}),
);
