/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash usage_events: sha256:c9fdc02bbe438fe0 */

import { sql } from "drizzle-orm";
import {
	foreignKey,
	index,
	jsonb,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { customerSchema } from "./customers";

export const usageEventSchema: any = pgTable(
	"usage_events",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		externalCustomerId: varchar("external_customer_id", {
			length: 255,
		}).notNull(),
		customerId: uuid("customer_id"),
		name: varchar("name", { length: 255 }).notNull(),
		properties: jsonb("properties").notNull().default({}),
		idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
		timestamp: timestamp("timestamp", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}).notNull(),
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
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "usage_events_customer_id_customers_id_fk_0",
		}).onDelete("set null"),
		index("usage_events_customer_name_idx").on(
			table.externalCustomerId,
			table.name,
			table.timestamp,
		),
		index("usage_events_name_timestamp_idx").on(table.name, table.timestamp),
		index("usage_events_timestamp_id_idx").on(table.timestamp, table.id),
		index("usage_events_customer_id_idx").on(table.customerId),
		index("usage_events_customer_id_name_timestamp_idx").on(
			table.customerId,
			table.name,
			table.timestamp,
		),
		uniqueIndex("usage_events_customer_idempotency_key_idx")
			.on(table.customerId, table.name, table.idempotencyKey)
			.where(sql.raw('"idempotency_key" IS NOT NULL')),
	],
);
