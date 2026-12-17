/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash usage_alerts: sha256:4f2b9c7e1a6d3058 */

import { sql } from "drizzle-orm";
import {
	boolean,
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

import { customerSchema } from "./customers";
import { meterSchema } from "./meters";
import { subscriptionItemSchema } from "./subscription-items";

export const usageAlertSchema: any = pgTable(
	"usage_alerts",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		customerId: uuid("customer_id").notNull(),
		meterId: uuid("meter_id"),
		subscriptionItemId: uuid("subscription_item_id"),
		usageLimit: integer("usage_limit"),
		thresholds: jsonb("thresholds").notNull().default([]),
		channels: jsonb("channels").notNull().default([]),
		stopAtLimit: boolean("stop_at_limit").notNull().default(false),
		metadata: jsonb("metadata"),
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
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "usage_alerts_customer_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.meterId],
			foreignColumns: [meterSchema.id],
			name: "usage_alerts_meter_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.subscriptionItemId],
			foreignColumns: [subscriptionItemSchema.id],
			name: "usage_alerts_subscription_item_fk",
		}).onDelete("cascade"),
		index("usage_alerts_customer_meter_idx").on(
			table.customerId,
			table.meterId,
		),
		index("usage_alerts_subscription_item_idx").on(table.subscriptionItemId),
		check(
			"usage_alerts_usage_limit_check",
			sql.raw('("usage_limit" IS NULL) OR ("usage_limit" > 0)'),
		),
		check(
			"usage_alerts_stop_at_limit_check",
			sql.raw('("stop_at_limit" = false) OR ("usage_limit" IS NOT NULL)'),
		),
		check(
			"usage_alerts_scope_check",
			sql.raw(
				'("meter_id" IS NOT NULL) OR ("subscription_item_id" IS NOT NULL)',
			),
		),
	],
);
