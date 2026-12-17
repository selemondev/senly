/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

import {
	foreignKey,
	index,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { pluginHookDeliveryStatus } from "../enums";
import { eventSchema } from "./events";

export const pluginHookDeliverySchema: any = pgTable(
	"plugin_hook_deliveries",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		eventId: uuid("event_id").notNull(),
		pluginId: varchar("plugin_id", { length: 255 }).notNull(),
		hook: varchar("hook", { length: 64 }).notNull(),
		status: pluginHookDeliveryStatus("status").notNull().default("pending"),
		claimedAt: timestamp("claimed_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		completedAt: timestamp("completed_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		error: text("error"),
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
			columns: [table.eventId],
			foreignColumns: [eventSchema.id],
			name: "plugin_hook_deliveries_event_fk",
		}).onDelete("restrict"),
		uniqueIndex("plugin_hook_deliveries_event_plugin_idx").on(
			table.eventId,
			table.pluginId,
		),
		index("plugin_hook_deliveries_status_idx").on(
			table.status,
			table.createdAt,
		),
	],
);
