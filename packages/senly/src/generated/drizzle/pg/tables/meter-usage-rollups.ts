/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash meter_usage_rollups: sha256:8e059ab3f7948a85 */

import {
	bigint,
	foreignKey,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { customerSchema } from "./customers";
import { meterSchema } from "./meters";

export const meterUsageRollupSchema: any = pgTable(
	"meter_usage_rollups",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		meterId: uuid("meter_id").notNull(),
		customerId: uuid("customer_id").notNull(),
		bucketStart: timestamp("bucket_start", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}).notNull(),
		eventCount: bigint("event_count", { mode: "number" }).notNull().default(0),
		valueCount: bigint("value_count", { mode: "number" }).notNull().default(0),
		valueSum: bigint("value_sum", { mode: "number" }).notNull().default(0),
		minValue: bigint("min_value", { mode: "number" }),
		maxValue: bigint("max_value", { mode: "number" }),
		lastValue: bigint("last_value", { mode: "number" }),
		lastTimestamp: timestamp("last_timestamp", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		lastEventId: uuid("last_event_id"),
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
			columns: [table.meterId],
			foreignColumns: [meterSchema.id],
			name: "meter_usage_rollups_meter_fk",
		}).onDelete("cascade"),
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "meter_usage_rollups_customer_fk",
		}).onDelete("cascade"),
		uniqueIndex("meter_usage_rollups_bucket_idx").on(
			table.meterId,
			table.customerId,
			table.bucketStart,
		),
	],
);
