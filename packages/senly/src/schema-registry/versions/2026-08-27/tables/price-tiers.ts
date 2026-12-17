import {
	check,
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
		unitAmount: column.bigint("unit_amount").notNull(),
		flatAmount: column.bigint("flat_amount").default(0n).notNull(),
		currency: column.string("currency", { length: 3 }).notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		priceTiersCurrencyCheck: check(
			"price_tiers_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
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
