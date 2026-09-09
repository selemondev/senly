/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash price_tiers: sha256:810f9ad25a812972 */

import { sql } from "drizzle-orm";
import {
	bigint,
	check,
	foreignKey,
	index,
	integer,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";

import { currencyType } from "../enums";
import { priceSchema } from "./prices__products";

export const priceTierSchema: any = pgTable(
	"price_tiers",
	{
		id: bigint("id", { mode: "number" }).primaryKey().notNull(),
		priceId: uuid("price_id").notNull(),
		upTo: integer("up_to"),
		unitAmount: integer("unit_amount").notNull(),
		flatAmount: integer("flat_amount").notNull().default(0),
		currency: currencyType("currency").notNull().default("KES"),
		createdAt: timestamp("created_at", {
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
			name: "price_tiers_price_id_prices_id_fk_0",
		}).onDelete("cascade"),
		index("price_tiers_price_idx").on(table.priceId),
		uniqueIndex("price_tiers_price_up_to_idx").on(table.priceId, table.upTo),
		uniqueIndex("price_tiers_single_infinity_idx")
			.on(table.priceId)
			.where(sql.raw('"up_to" IS NULL')),
		check(
			"price_tiers_up_to_check",
			sql.raw('("up_to" IS NULL) OR ("up_to" > 0)'),
		),
		check("price_tiers_unit_amount_check", sql.raw('"unit_amount" >= 0')),
		check("price_tiers_flat_amount_check", sql.raw('"flat_amount" >= 0')),
	],
);
