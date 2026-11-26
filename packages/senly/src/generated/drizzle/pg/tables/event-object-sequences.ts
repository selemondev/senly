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

export const eventObjectSequenceSchema: any = pgTable(
	"event_object_sequences",
	{
		objectType: varchar("object_type", { length: 50 }).notNull(),
		objectId: varchar("object_id", { length: 255 }).notNull(),
		lastSequence: integer("last_sequence").notNull().default(0),
	},
	(table) => [
		primaryKey({ columns: [table.objectType, table.objectId] }),
		check(
			"event_object_sequences_last_sequence_check",
			sql.raw('"last_sequence" >= 0'),
		),
	],
);
