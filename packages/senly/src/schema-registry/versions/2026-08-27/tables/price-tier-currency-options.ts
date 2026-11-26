import {
	check,
	column,
	defineTable,
	foreignKey,
	nonNegative,
	unique,
} from "@senly/schema";

export const priceTierCurrencyOptionSchema = defineTable(
	"price_tier_currency_options",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		priceTierId: column.bigint("price_tier_id").notNull(),
		currency: column.string("currency", { length: 3 }).notNull(),
		unitAmount: column.bigint("unit_amount").notNull(),
		flatAmount: column.bigint("flat_amount").default(0n).notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		priceTierCurrencyOptionsTierCurrencyIdxUnique: unique(
			"price_tier_currency_options_tier_currency_idx",
		).on(table.priceTierId, table.currency),
		priceTierCurrencyOptionsCurrencyCheck: check(
			"price_tier_currency_options_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
		priceTierCurrencyOptionsUnitAmountCheck: nonNegative(
			"price_tier_currency_options_unit_amount_check",
			table.unitAmount,
		),
		priceTierCurrencyOptionsFlatAmountCheck: nonNegative(
			"price_tier_currency_options_flat_amount_check",
			table.flatAmount,
		),
		priceTierCurrencyOptionsPriceTierIdPriceTiersIdFk0ForeignKey: foreignKey(
			"price_tier_currency_options_price_tier_id_price_tiers_id_fk_0",
		)
			.columns(table.priceTierId)
			.references((schema) => schema.priceTierSchema!.id!)
			.onDelete("cascade"),
	}),
);
