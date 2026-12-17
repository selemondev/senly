/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

import { sql } from "drizzle-orm";
import {
	check,
	foreignKey,
	integer,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { customerSchema } from "./customers";

export const limitUsageCounterSchema: any = pgTable(
	"limit_usage_counters",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		customerId: uuid("customer_id").notNull(),
		counterKey: varchar("counter_key", { length: 255 }).notNull(),
		used: integer("used").notNull(),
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
			name: "limit_usage_counters_customer_id_fk",
		}).onDelete("restrict"),
		uniqueIndex("limit_usage_counters_customer_key_idx").on(
			table.customerId,
			table.counterKey,
		),
		check("limit_usage_counters_used_check", sql.raw('"used" >= 0')),
	],
);
