/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

import { sql } from "drizzle-orm";
import {
	check,
	integer,
	pgTable,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

export const invoiceNumberSequenceSchema: any = pgTable(
	"invoice_number_sequences",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		prefix: varchar("prefix", { length: 20 }).notNull(),
		lastValue: integer("last_value").notNull().default(0),
	},
	(table) => [
		uniqueIndex("invoice_number_sequences_prefix_idx").on(table.prefix),
		check(
			"invoice_number_sequences_last_value_check",
			sql.raw('"last_value" >= 0'),
		),
	],
);
