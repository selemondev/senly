/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

import { sql } from "drizzle-orm";
import { check, pgTable, timestamp, varchar } from "drizzle-orm/pg-core";

export const payoutLimitLockSchema: any = pgTable(
	"payout_limit_locks",
	{
		currency: varchar("currency", { length: 3 }).primaryKey().notNull(),
		updatedAt: timestamp("updated_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		})
			.notNull()
			.defaultNow(),
	},
	() => [
		check(
			"payout_limit_locks_currency_check",
			sql.raw(`"currency" ~ '^[A-Z]{3}$'`),
		),
	],
);
