import {
	check,
	column,
	defineTable,
	foreignKey,
	nonNegative,
	positiveWhenPresent,
	unique,
} from "@senly/schema";

export const discountCurrencyOptionSchema = defineTable(
	"discount_currency_options",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		discountId: column.uuid("discount_id").notNull(),
		currency: column.string("currency", { length: 3 }).notNull(),
		amountOff: column.bigint("amount_off"),
		minimumAmount: column.bigint("minimum_amount").default(0n).notNull(),
		maximumDiscountAmount: column
			.bigint("maximum_discount_amount")
			.default(0n)
			.notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		discountCurrencyOptionsDiscountCurrencyIdxUnique: unique(
			"discount_currency_options_discount_currency_idx",
		).on(table.discountId, table.currency),
		discountCurrencyOptionsCurrencyCheck: check(
			"discount_currency_options_currency_check",
			table.currency.matches("^[A-Z]{3}$"),
		),
		discountCurrencyOptionsAmountOffCheck: positiveWhenPresent(
			"discount_currency_options_amount_off_check",
			table.amountOff,
		),
		discountCurrencyOptionsMinimumAmountCheck: nonNegative(
			"discount_currency_options_minimum_amount_check",
			table.minimumAmount,
		),
		discountCurrencyOptionsMaximumDiscountAmountCheck: nonNegative(
			"discount_currency_options_maximum_discount_amount_check",
			table.maximumDiscountAmount,
		),
		discountCurrencyOptionsDiscountIdDiscountsIdFk0ForeignKey: foreignKey(
			"discount_currency_options_discount_id_discounts_id_fk_0",
		)
			.columns(table.discountId)
			.references((schema) => schema.discountSchema!.id!)
			.onDelete("cascade"),
	}),
);
