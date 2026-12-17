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

import { limitUsageOperation } from "../enums";
import { customerSchema } from "./customers";

export const limitUsageChangeSchema: any = pgTable(
	"limit_usage_changes",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		customerId: uuid("customer_id").notNull(),
		counterKey: varchar("counter_key", { length: 255 }).notNull(),
		idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
		operation: limitUsageOperation("operation").notNull(),
		amount: integer("amount").notNull(),
		usedAfter: integer("used_after").notNull(),
		createdAt: timestamp("created_at", {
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
			name: "limit_usage_changes_customer_id_fk",
		}).onDelete("restrict"),
		uniqueIndex("limit_usage_changes_customer_idempotency_idx").on(
			table.customerId,
			table.idempotencyKey,
		),
		check("limit_usage_changes_used_after_check", sql.raw('"used_after" >= 0')),
	],
);
