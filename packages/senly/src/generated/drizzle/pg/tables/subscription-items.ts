/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash subscription_items: sha256:35b04d441edff53c */

import { sql } from "drizzle-orm";
import {
	check,
	foreignKey,
	index,
	integer,
	jsonb,
	pgTable,
	timestamp,
	uuid,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { meterSchema } from "./meters";
import { priceSchema } from "./prices__products";
import { subscriptionSchema } from "./subscriptions";

export const subscriptionItemSchema: any = pgTable(
	"subscription_items",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		subscriptionId: uuid("subscription_id").notNull(),
		priceId: uuid("price_id").notNull(),
		quantity: integer("quantity").notNull().default(1),
		metadata: jsonb("metadata"),
		meterId: uuid("meter_id"),
		endedAt: timestamp("ended_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		copiedFromItemId: uuid("copied_from_item_id"),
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
			columns: [table.subscriptionId],
			foreignColumns: [subscriptionSchema.id],
			name: "subscription_items_subscription_id_subscriptions_id_fk_0",
		}).onDelete("cascade"),
		foreignKey({
			columns: [table.priceId],
			foreignColumns: [priceSchema.id],
			name: "subscription_items_price_id_prices_id_fk_1",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.meterId],
			foreignColumns: [meterSchema.id],
			name: "subscription_items_meter_id_meters_id_fk_2",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.copiedFromItemId],
			foreignColumns: [table.id],
			name: "subscription_items_copied_from_item_id_fk_3",
		}).onDelete("no action"),
		index("subscription_item_subscription_idx").on(table.subscriptionId),
		index("subscription_item_price_idx").on(table.priceId),
		index("subscription_item_copied_from_item_idx").on(table.copiedFromItemId),
		index("subscription_item_meter_idx").on(table.meterId),
		check("subscription_items_quantity_check", sql.raw('"quantity" > 0')),
	],
);
