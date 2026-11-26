import {
	and,
	check,
	column,
	dateRange,
	defineTable,
	index,
	or,
	positive,
	unique,
} from "@senly/schema";

export const discountSchema = defineTable(
	"discounts",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		code: column.string("code", { length: 50 }).notNull(),
		normalizedCode: column.string("normalized_code", { length: 50 }).notNull(),
		name: column.string("name", { length: 255 }),
		description: column.text("description"),
		type: column
			.enum("type", ["PERCENTAGE", "FIXED_AMOUNT"] as const, {
				enumName: "discount_type",
			})
			.default("FIXED_AMOUNT")
			.notNull(),
		value: column.bigint("value").notNull(),
		percentOff: column.integer("percent_off"),
		amountOff: column.bigint("amount_off"),
		currency: column.string("currency", { length: 3 }),
		percentBasisPoints: column.integer("percent_basis_points"),
		minimumAmount: column.bigint("minimum_amount").notNull(),
		maximumDiscountAmount: column.bigint("maximum_discount_amount").notNull(),
		maxUses: column.integer("max_uses"),
		maxUsesPerCustomer: column
			.integer("max_uses_per_customer")
			.default(1)
			.notNull(),
		duration: column
			.enum("duration", ["ONCE", "FOREVER", "REPEATING"] as const, {
				enumName: "discount_duration",
			})
			.default("ONCE")
			.notNull(),
		durationInMonths: column.integer("duration_in_months"),
		startsAt: column.timestamptz("starts_at"),
		expiresAt: column.timestamptz("expires_at"),
		appliesToAllProducts: column
			.boolean("applies_to_all_products")
			.default(false)
			.notNull(),
		appliesToAllPrices: column
			.boolean("applies_to_all_prices")
			.default(false)
			.notNull(),
		appliesToAllCustomers: column
			.boolean("applies_to_all_customers")
			.default(true)
			.notNull(),
		firstTimeCustomerOnly: column
			.boolean("first_time_customer_only")
			.default(false)
			.notNull(),
		active: column.boolean("active").default(true).notNull(),
		metadata: column.json("metadata"),
		deleted: column.boolean("deleted").default(false).notNull(),
		deletedAt: column.timestamptz("deleted_at"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		discountsCodeUniqueIdxUnique: unique("discounts_code_unique_idx")
			.on(table.normalizedCode)
			.when(table.deleted.eq(false)),
		discountsActiveIdxIndex: index("discounts_active_idx").on(
			table.active,
			table.deleted,
		),
		discountsValuePositiveCheck: positive(
			"discounts_value_positive_check",
			table.value,
		),
		discountsCurrencyCheck: check(
			"discounts_currency_check",
			or(table.currency.isNull(), table.currency.matches("^[A-Z]{3}$")),
		),
		discountsValueByTypeCheck: check(
			"discounts_value_by_type_check",
			or(
				and(
					table.type.eq("PERCENTAGE"),
					table.percentOff.isNotNull(),
					table.percentOff.gte(1),
					table.percentOff.lte(100),
					table.amountOff.isNull(),
				),
				and(
					table.type.eq("FIXED_AMOUNT"),
					table.amountOff.isNotNull(),
					table.amountOff.gt(0n),
					table.percentOff.isNull(),
					table.currency.isNotNull(),
				),
			),
		),
		discountsCurrencyRequiredForAmountsCheck: check(
			"discounts_currency_required_for_amounts_check",
			or(
				table.currency.isNotNull(),
				and(
					table.amountOff.isNull(),
					table.minimumAmount.eq(0n),
					table.maximumDiscountAmount.eq(0n),
				),
			),
		),
		discountsDurationMonthsCheck: check(
			"discounts_duration_months_check",
			or(
				and(
					table.duration.eq("REPEATING"),
					table.durationInMonths.isNotNull(),
					table.durationInMonths.gt(0),
				),
				table.duration.ne("REPEATING"),
			),
		),
		discountsDateRangeCheck: dateRange("discounts_date_range_check", {
			start: table.startsAt,
			end: table.expiresAt,
		}),
	}),
);
