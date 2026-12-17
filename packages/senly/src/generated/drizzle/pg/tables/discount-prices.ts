/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash discount_prices: sha256:63146667940d1f57 */

import {
	bigint,
	foreignKey,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";

import { discountSchema } from "./discounts";
import { priceSchema } from "./prices__products";

export const discountPriceSchema: any = pgTable(
	"discount_prices",
	{
		id: bigint("id", { mode: "number" }).primaryKey().notNull(),
		discountId: uuid("discount_id").notNull(),
		priceId: uuid("price_id").notNull(),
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
			columns: [table.discountId],
			foreignColumns: [discountSchema.id],
			name: "discount_prices_discount_id_discounts_id_fk_0",
		}).onDelete("cascade"),
		foreignKey({
			columns: [table.priceId],
			foreignColumns: [priceSchema.id],
			name: "discount_prices_price_id_prices_id_fk_1",
		}).onDelete("cascade"),
		uniqueIndex("discount_prices_discount_price_idx").on(
			table.discountId,
			table.priceId,
		),
	],
);
