/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

import { sql } from "drizzle-orm";
import {
	bigint,
	check,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { reportingObjectType } from "../enums";

export const reportingValueSchema: any = pgTable(
	"reporting_values",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		objectType: reportingObjectType("object_type").notNull(),
		objectId: uuid("object_id").notNull(),
		currency: varchar("currency", { length: 3 }).notNull(),
		amount: bigint("amount", { mode: "number" }).notNull(),
		rate: varchar("rate", { length: 64 }).notNull(),
		source: varchar("source", { length: 255 }).notNull(),
		date: varchar("date", { length: 64 }).notNull(),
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
		uniqueIndex("reporting_values_object_idx").on(
			table.objectType,
			table.objectId,
		),
		check(
			"reporting_values_currency_check",
			sql.raw("\"currency\" ~ '^[A-Z]{3}$'"),
		),
	],
);
