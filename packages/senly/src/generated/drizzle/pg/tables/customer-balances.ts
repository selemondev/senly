/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

import { sql } from "drizzle-orm";
import {
	bigint,
	check,
	foreignKey,
	pgTable,
	timestamp,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";

import { customerSchema } from "./customers";

export const customerBalanceSchema: any = pgTable(
	"customer_balances",
	{
		customerId: uuid("customer_id").primaryKey().notNull(),
		currency: varchar("currency", { length: 3 }).primaryKey().notNull(),
		balance: bigint("balance", { mode: "number" }).notNull().default(0),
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
			name: "customer_balances_customer_fk",
		}).onDelete("restrict"),
		check(
			"customer_balances_currency_check",
			sql.raw(`"currency" ~ '^[A-Z]{3}$'`),
		),
		check("customer_balances_balance_check", sql.raw('"balance" >= 0')),
	],
);
