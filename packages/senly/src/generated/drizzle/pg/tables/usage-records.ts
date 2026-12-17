/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash usage_records: sha256:8fb9134b3de325dc */

import { sql } from "drizzle-orm";
import {
	check,
	foreignKey,
	index,
	integer,
	jsonb,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { priceSchema } from "./prices__products";
import { subscriptionItemSchema } from "./subscription-items";
import { subscriptionSchema } from "./subscriptions";

export const usageRecordSchema: any = pgTable(
	"usage_records",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		subscriptionId: uuid("subscription_id").notNull(),
		subscriptionItemId: uuid("subscription_item_id").notNull(),
		priceId: uuid("price_id").notNull(),
		quantity: integer("quantity").notNull(),
		recordedAt: timestamp("recorded_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}).notNull(),
		idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
		metadata: jsonb("metadata"),
		createdAt: timestamp("created_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		})
			.notNull()
			.defaultNow(),
		canceledAt: timestamp("canceled_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
	},
	(table) => [
		foreignKey({
			columns: [table.subscriptionId],
			foreignColumns: [subscriptionSchema.id],
			name: "usage_records_subscription_id_subscriptions_id_fk_0",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.subscriptionItemId],
			foreignColumns: [subscriptionItemSchema.id],
			name: "usage_records_subscription_item_id_subscription_items_id_fk_1",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.priceId],
			foreignColumns: [priceSchema.id],
			name: "usage_records_price_id_prices_id_fk_2",
		}).onDelete("restrict"),
		index("usage_records_subscription_idx").on(
			table.subscriptionId,
			table.recordedAt,
		),
		index("usage_records_subscription_item_idx").on(
			table.subscriptionItemId,
			table.recordedAt,
		),
		index("usage_records_recorded_at_idx").on(table.recordedAt),
		uniqueIndex("usage_records_idempotency_key_idx")
			.on(table.idempotencyKey)
			.where(sql.raw('"idempotency_key" IS NOT NULL')),
		check("usage_records_quantity_check", sql.raw('"quantity" >= 0')),
	],
);
