/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash events: sha256:a3ba25c54b5260e3 */

import { sql } from "drizzle-orm";
import {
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

export const eventSchema: any = pgTable(
	"events",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		type: varchar("type", { length: 255 }).notNull(),
		data: jsonb("data").notNull(),
		objectType: varchar("object_type", { length: 50 }),
		objectId: varchar("object_id", { length: 255 }),
		apiVersion: varchar("api_version", { length: 20 }).notNull(),
		idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
		deliveryCount: integer("delivery_count").notNull().default(0),
		lastDeliveredAt: timestamp("last_delivered_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		lastDeliveryStatus: varchar("last_delivery_status", { length: 50 }),
		successfulDeliveries: integer("successful_deliveries").notNull().default(0),
		failedDeliveries: integer("failed_deliveries").notNull().default(0),
		requestId: varchar("request_id", { length: 255 }),
		dataRedactedAt: timestamp("data_redacted_at", {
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
	},
	(table) => [
		index("events_type_idx").on(table.type),
		index("events_object_idx").on(table.objectType, table.objectId),
		index("events_created_at_idx").on(table.createdAt),
		index("events_redaction_idx").on(table.dataRedactedAt, table.createdAt),
		uniqueIndex("events_idempotency_key_idx")
			.on(table.idempotencyKey)
			.where(sql.raw('"idempotency_key" IS NOT NULL')),
	],
);
