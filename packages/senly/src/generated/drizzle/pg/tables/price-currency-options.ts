/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

import { sql } from "drizzle-orm";
import {
	bigint,
	check,
	foreignKey,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { priceSchema } from "./prices__products";

export const priceCurrencyOptionSchema: any = pgTable(
	"price_currency_options",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		priceId: uuid("price_id").notNull(),
		currency: varchar("currency", { length: 3 }).notNull(),
		unitAmount: bigint("unit_amount", { mode: "number" }),
		billingThresholdAmountGte: bigint("billing_threshold_amount_gte", {
			mode: "number",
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
		foreignKey({
			columns: [table.priceId],
			foreignColumns: [priceSchema.id],
			name: "price_currency_options_price_id_prices_id_fk_0",
		}).onDelete("cascade"),
		uniqueIndex("price_currency_options_price_currency_idx").on(
			table.priceId,
			table.currency,
		),
		check(
			"price_currency_options_currency_check",
			sql.raw("\"currency\" ~ '^[A-Z]{3}$'"),
		),
		check(
			"price_currency_options_unit_amount_check",
			sql.raw('("unit_amount" IS NULL) OR ("unit_amount" >= 0)'),
		),
		check(
			"price_currency_options_billing_threshold_check",
			sql.raw(
				'("billing_threshold_amount_gte" IS NULL) OR ("billing_threshold_amount_gte" > 0)',
			),
		),
	],
);
