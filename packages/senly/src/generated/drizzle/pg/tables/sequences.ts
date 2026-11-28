/* Generated from Senly schema version 2026-11-26. DO NOT EDIT. */
/* eslint-disable */

import { sql } from "drizzle-orm";
import {
	check,
	integer,
	pgTable,
	primaryKey,
	varchar,
} from "drizzle-orm/pg-core";

export const sequenceSchema: any = pgTable(
	"sequences",
	{
		scope: varchar("scope", { length: 64 }).notNull(),
		key: varchar("key", { length: 255 }).notNull(),
		lastValue: integer("last_value").notNull().default(0),
	},
	(table) => [
		primaryKey({ columns: [table.scope, table.key] }),
		check("sequences_last_value_check", sql.raw('"last_value" >= 0')),
	],
);
