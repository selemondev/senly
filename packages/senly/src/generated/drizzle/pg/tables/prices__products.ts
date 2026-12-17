/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash products: sha256:4ee663b4fdc1eb80 */
/* source-hash prices: sha256:4f2fcf5f5f69bd95 */

import { sql } from "drizzle-orm";
import {
	bigint,
	boolean,
	check,
	foreignKey,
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

import {
	billingIntervalType,
	modelType,
	priceType,
	productType,
	taxBehaviorType,
	usageAggregationType,
} from "../enums";
import { meterSchema } from "./meters";

export const productSchema: any = pgTable(
	"products",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		name: varchar("name", { length: 255 }).notNull(),
		normalizedName: varchar("normalized_name", { length: 255 }).notNull(),
		description: text("description"),
		type: productType("type"),
		images: jsonb("images").notNull().default([]),
		marketingFeatures: jsonb("marketing_features"),
		packageDimensions: jsonb("package_dimensions"),
		shippable: boolean("shippable").notNull().default(false),
		url: text("url"),
		active: boolean("active").notNull().default(true),
		metadata: jsonb("metadata"),
		deleted: boolean("deleted").notNull().default(false),
		defaultPriceId: uuid("default_price_id"),
		tax: integer("tax").notNull().default(0),
		taxBasisPoints: integer("tax_basis_points"),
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
		dunning: jsonb("dunning"),
	},
	(table) => [
		foreignKey({
			columns: [table.defaultPriceId],
			foreignColumns: [priceSchema.id],
			name: "products_default_price_id_prices_id_fk_0",
		}).onDelete("set null"),
		uniqueIndex("product_name_unique_idx")
			.on(table.normalizedName)
			.where(sql.raw('"deleted" = false')),
	],
);

export const priceSchema: any = pgTable(
	"prices",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		productId: uuid("product_id").notNull(),
		meterId: uuid("meter_id"),
		unitAmount: bigint("unit_amount", { mode: "number" }).notNull().default(0),
		currency: varchar("currency", { length: 3 }).notNull(),
		type: priceType("type").notNull().default("ONE_TIME"),
		model: modelType("model").notNull().default("FLAT"),
		billingInterval: billingIntervalType("billing_interval"),
		billingIntervalCount: integer("billing_interval_count"),
		trialPeriodDays: integer("trial_period_days"),
		usageAggregation: usageAggregationType("usage_aggregation"),
		transformQuantityDivideBy: integer("transform_quantity_divide_by"),
		transformQuantityRound: varchar("transform_quantity_round", { length: 10 }),
		active: boolean("active").notNull().default(true),
		archivedAt: timestamp("archived_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		metadata: jsonb("metadata"),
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
		billingThresholdAmountGte: bigint("billing_threshold_amount_gte", {
			mode: "number",
		}),
		taxBehavior: taxBehaviorType("tax_behavior").notNull().default("exclusive"),
	},
	(table) => [
		check("prices_currency_check", sql.raw("\"currency\" ~ '^[A-Z]{3}$'")),
		foreignKey({
			columns: [table.productId],
			foreignColumns: [productSchema.id],
			name: "prices_product_id_products_id_fk_0",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.meterId],
			foreignColumns: [meterSchema.id],
			name: "prices_meter_id_meters_id_fk_1",
		}).onDelete("restrict"),
		index("price_product_id_idx").on(table.productId),
		index("price_meter_id_idx").on(table.meterId),
		index("price_product_active_idx").on(table.productId, table.active),
		uniqueIndex("prices_id_product_id_idx").on(table.id, table.productId),
		check(
			"price_recurring_fields_check",
			sql.raw(
				'(("type" IN (\'RECURRING\', \'METERED\')) AND ("billing_interval" IS NOT NULL) AND ("billing_interval_count" IS NOT NULL) AND ("billing_interval_count" > 0)) OR (("type" = \'ONE_TIME\') AND ("billing_interval" IS NULL) AND ("billing_interval_count" IS NULL) AND ("trial_period_days" IS NULL))',
			),
		),
		check(
			"price_meter_check",
			sql.raw(
				'(("type" = \'METERED\') AND ("meter_id" IS NOT NULL)) OR (("type" != \'METERED\') AND ("meter_id" IS NULL))',
			),
		),
		check(
			"price_usage_aggregation_check",
			sql.raw(
				"((\"model\" IN ('PER_UNIT', 'TIERED', 'VOLUME')) AND (\"usage_aggregation\" IS NOT NULL)) OR ((\"model\" NOT IN ('PER_UNIT', 'TIERED', 'VOLUME')) AND (\"usage_aggregation\" IS NULL))",
			),
		),
		check(
			"price_unit_amount_check",
			sql.raw(
				"((\"model\" IN ('FLAT', 'PER_UNIT', 'PACKAGE')) AND (\"unit_amount\" IS NOT NULL) AND (\"unit_amount\" >= 0)) OR (\"model\" IN ('TIERED', 'VOLUME'))",
			),
		),
		check(
			"price_trial_period_check",
			sql.raw('("trial_period_days" IS NULL) OR ("trial_period_days" >= 0)'),
		),
		check(
			"price_transform_quantity_check",
			sql.raw(
				'("transform_quantity_divide_by" IS NULL) OR ("transform_quantity_divide_by" > 0)',
			),
		),
		check(
			"price_package_size_check",
			sql.raw(
				'("model" NOT IN (\'PACKAGE\')) OR ("transform_quantity_divide_by" IS NOT NULL)',
			),
		),
	],
);
