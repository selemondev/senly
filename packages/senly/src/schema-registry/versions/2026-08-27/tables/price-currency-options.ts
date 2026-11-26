import {
	check,
	column,
	defineTable,
	foreignKey,
	nonNegativeWhenPresent,
	positiveWhenPresent,
	unique,
} from "@senly/schema";

export const priceCurrencyOptionSchema = defineTable(
	"price_currency_options",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		priceId: column.uuid("price_id").notNull(),
		currency: column.string("currency", { length: 3 }).notNull(),
		unitAmount: column.bigint("unit_amount"),
		billingThresholdAmountGte: column.bigint("billing_threshold_amount_gte"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		priceCurrencyOptionsPriceCurrencyIdxUnique: unique(
			"price_currency_options_price_currency_idx",
		).on(table.priceId, table.currency),
		priceCurrencyOptionsCurrencyCheck: check(
			"price_currency_options_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
		priceCurrencyOptionsUnitAmountCheck: nonNegativeWhenPresent(
			"price_currency_options_unit_amount_check",
			table.unitAmount,
		),
		priceCurrencyOptionsBillingThresholdCheck: positiveWhenPresent(
			"price_currency_options_billing_threshold_check",
			table.billingThresholdAmountGte,
		),
		priceCurrencyOptionsPriceIdPricesIdFk0ForeignKey: foreignKey(
			"price_currency_options_price_id_prices_id_fk_0",
		)
			.columns(table.priceId)
			.references((schema) => schema.priceSchema!.id!)
			.onDelete("cascade"),
	}),
);
