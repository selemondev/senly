/**
 * Version snapshot: 2026-08-27
 * Table: price_tiers
 *
 * Source of truth for `priceTierSchema` at the pre-production 2026-08-27 baseline.
 */
import {
	column,
	defineTable,
	foreignKey,
	index,
	nonNegative,
	positiveWhenPresent,
	unique,
} from "@senly/schema";

export const priceTierSchema = defineTable(
	"price_tiers",
	{
		id: column.bigint("id").primaryKey().autoIncrement(),
		priceId: column.uuid("price_id").notNull(),
		upTo: column.integer("up_to"),
		unitAmount: column.integer("unit_amount").notNull(),
		flatAmount: column.integer("flat_amount").default(0).notNull(),
		currency: column
			.enum("currency", ["KES"] as const, { enumName: "currency_type" })
			.default("KES")
			.notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		priceTiersPriceIdxIndex: index("price_tiers_price_idx").on(table.priceId),
		priceTiersPriceUpToIdxUnique: unique("price_tiers_price_up_to_idx").on(
			table.priceId,
			table.upTo,
		),
		priceTiersSingleInfinityIdxUnique: unique("price_tiers_single_infinity_idx")
			.on(table.priceId)
			.when(table.upTo.isNull()),
		priceTiersUpToCheck: positiveWhenPresent(
			"price_tiers_up_to_check",
			table.upTo,
		),
		priceTiersUnitAmountCheck: nonNegative(
			"price_tiers_unit_amount_check",
			table.unitAmount,
		),
		priceTiersFlatAmountCheck: nonNegative(
			"price_tiers_flat_amount_check",
			table.flatAmount,
		),
		priceTiersPriceIdPricesIdFk0ForeignKey: foreignKey(
			"price_tiers_price_id_prices_id_fk_0",
		)
			.columns(table.priceId)
			.references((schema) => schema.priceSchema!.id!)
			.onDelete("cascade"),
	}),
);
