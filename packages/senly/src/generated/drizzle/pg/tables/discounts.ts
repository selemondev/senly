/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash discounts: sha256:ca6e0c06d8fdc435 */

import { sql } from "drizzle-orm";
import {
	bigint,
	boolean,
	check,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { discountDuration, discountType } from "../enums";

export const discountSchema: any = pgTable(
	"discounts",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		code: varchar("code", { length: 50 }).notNull(),
		normalizedCode: varchar("normalized_code", { length: 50 }).notNull(),
		name: varchar("name", { length: 255 }),
		description: text("description"),
		type: discountType("type").notNull().default("FIXED_AMOUNT"),
		value: bigint("value", { mode: "number" }).notNull(),
		percentOff: integer("percent_off"),
		amountOff: bigint("amount_off", { mode: "number" }),
		currency: varchar("currency", { length: 3 }),
		percentBasisPoints: integer("percent_basis_points"),
		minimumAmount: bigint("minimum_amount", { mode: "number" }).notNull(),
		maximumDiscountAmount: bigint("maximum_discount_amount", {
			mode: "number",
		}).notNull(),
		maxUses: integer("max_uses"),
		maxUsesPerCustomer: integer("max_uses_per_customer").notNull().default(1),
		duration: discountDuration("duration").notNull().default("ONCE"),
		durationInMonths: integer("duration_in_months"),
		startsAt: timestamp("starts_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		expiresAt: timestamp("expires_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		appliesToAllProducts: boolean("applies_to_all_products")
			.notNull()
			.default(false),
		appliesToAllPrices: boolean("applies_to_all_prices")
			.notNull()
			.default(false),
		appliesToAllCustomers: boolean("applies_to_all_customers")
			.notNull()
			.default(true),
		firstTimeCustomerOnly: boolean("first_time_customer_only")
			.notNull()
			.default(false),
		active: boolean("active").notNull().default(true),
		metadata: jsonb("metadata"),
		deleted: boolean("deleted").notNull().default(false),
		deletedAt: timestamp("deleted_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		createdAt: timestamp("created_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		})
			.notNull()
			.defaultNow(),
		updatedAt: timestamp("updated_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		})
			.notNull()
			.defaultNow(),
	},
	(table) => [
		index("discounts_active_idx").on(table.active, table.deleted),
		uniqueIndex("discounts_code_unique_idx")
			.on(table.normalizedCode)
			.where(sql.raw('"deleted" = false')),
		check("discounts_value_positive_check", sql.raw('"value" > 0')),
		check(
			"discounts_currency_check",
			sql.raw('("currency" IS NULL) OR ("currency" ~ \'^[A-Z]{3}$\')'),
		),
		check(
			"discounts_value_by_type_check",
			sql.raw(
				'(("type" = \'PERCENTAGE\') AND ("percent_off" IS NOT NULL) AND ("percent_off" >= 1) AND ("percent_off" <= 100) AND ("amount_off" IS NULL)) OR (("type" = \'FIXED_AMOUNT\') AND ("amount_off" IS NOT NULL) AND ("amount_off" > 0) AND ("percent_off" IS NULL) AND ("currency" IS NOT NULL))',
			),
		),
		check(
			"discounts_currency_required_for_amounts_check",
			sql.raw(
				'("currency" IS NOT NULL) OR (("amount_off" IS NULL) AND ("minimum_amount" = 0) AND ("maximum_discount_amount" = 0))',
			),
		),
		check(
			"discounts_duration_months_check",
			sql.raw(
				'(("duration" = \'REPEATING\') AND ("duration_in_months" IS NOT NULL) AND ("duration_in_months" > 0)) OR ("duration" != \'REPEATING\')',
			),
		),
		check(
			"discounts_date_range_check",
			sql.raw(
				'("starts_at" IS NULL) OR ("expires_at" IS NULL) OR ("starts_at" < "expires_at")',
			),
		),
	],
);
