/**
 * Version snapshot: 2026-08-27
 * Table: discounts
 *
 * Source of truth for `discountSchema` at the pre-production 2026-08-27 baseline.
 */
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
		value: column.integer("value").notNull(),
		minimumAmount: column.integer("minimum_amount").notNull(),
		maximumDiscountAmount: column.integer("maximum_discount_amount").notNull(),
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
		updatedAt: column.timestamptz("updated_at").notNull().runtimeOnUpdateNow(),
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
		discountsPercentageRangeCheck: check(
			"discounts_percentage_range_check",
			or(
				and(
					table.type.eq("PERCENTAGE"),
					table.value.gt(0),
					table.value.lte(100),
				),
				table.type.eq("FIXED_AMOUNT"),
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
