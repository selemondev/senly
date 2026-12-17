/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash meters: sha256:c55eb3383913f99f */

import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	index,
	jsonb,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { usageAggregationType } from "../enums";

export const meterSchema: any = pgTable(
	"meters",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		name: varchar("name", { length: 255 }).notNull(),
		slug: varchar("slug", { length: 255 }).notNull(),
		eventName: varchar("event_name", { length: 255 }).notNull(),
		filter: jsonb("filter"),
		aggregation: usageAggregationType("aggregation").notNull(),
		aggregationProperty: varchar("aggregation_property", { length: 255 }),
		active: boolean("active").notNull().default(true),
		metadata: jsonb("metadata"),
		createdAt: timestamp("created_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		})
			.notNull()
			.defaultNow(),
		rollupsReadyAt: timestamp("rollups_ready_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		updatedAt: timestamp("updated_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		})
			.notNull()
			.defaultNow(),
	},
	(table) => [
		index("meters_event_name_idx").on(table.eventName),
		index("meters_active_idx").on(table.active),
		uniqueIndex("meters_slug_idx").on(table.slug),
		check(
			"meters_aggregation_property_check",
			sql.raw(
				'(("aggregation" = \'COUNT\') AND ("aggregation_property" IS NULL)) OR (("aggregation" != \'COUNT\') AND ("aggregation_property" IS NOT NULL))',
			),
		),
	],
);
