/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash checkout_session_line_items: sha256:37efe80a4ed156d7 */

import { sql } from "drizzle-orm";
import {
	bigint,
	check,
	foreignKey,
	index,
	integer,
	pgTable,
	timestamp,
	uuid,
} from "drizzle-orm/pg-core";

import { checkoutSessionSchema } from "./checkout-sessions";
import { priceSchema } from "./prices__products";

export const checkoutSessionLineItemSchema: any = pgTable(
	"checkout_session_line_items",
	{
		id: bigint("id", { mode: "number" }).primaryKey().notNull(),
		sessionId: uuid("session_id").notNull(),
		priceId: uuid("price_id").notNull(),
		quantity: integer("quantity").notNull().default(1),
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
			columns: [table.sessionId],
			foreignColumns: [checkoutSessionSchema.id],
			name: "checkout_session_line_items_session_id_fk",
		}).onDelete("cascade"),
		foreignKey({
			columns: [table.priceId],
			foreignColumns: [priceSchema.id],
			name: "checkout_session_line_items_price_id_prices_id_fk_1",
		}).onDelete("restrict"),
		index("checkout_session_line_item_session_idx").on(table.sessionId),
		index("checkout_session_line_item_price_idx").on(table.priceId),
		check(
			"checkout_session_line_item_quantity_check",
			sql.raw('"quantity" > 0'),
		),
	],
);
