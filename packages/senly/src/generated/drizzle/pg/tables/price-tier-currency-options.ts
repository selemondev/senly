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

import { priceTierSchema } from "./price-tiers";

export const priceTierCurrencyOptionSchema: any = pgTable(
	"price_tier_currency_options",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		priceTierId: bigint("price_tier_id", { mode: "number" }).notNull(),
		currency: varchar("currency", { length: 3 }).notNull(),
		unitAmount: bigint("unit_amount", { mode: "number" }).notNull(),
		flatAmount: bigint("flat_amount", { mode: "number" }).notNull().default(0),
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
			columns: [table.priceTierId],
			foreignColumns: [priceTierSchema.id],
			name: "price_tier_currency_options_price_tier_id_price_tiers_id_fk_0",
		}).onDelete("cascade"),
		uniqueIndex("price_tier_currency_options_tier_currency_idx").on(
			table.priceTierId,
			table.currency,
		),
		check(
			"price_tier_currency_options_currency_check",
			sql.raw("\"currency\" ~ '^[A-Z]{3}$'"),
		),
		check(
			"price_tier_currency_options_unit_amount_check",
			sql.raw('"unit_amount" >= 0'),
		),
		check(
			"price_tier_currency_options_flat_amount_check",
			sql.raw('"flat_amount" >= 0'),
		),
	],
);
