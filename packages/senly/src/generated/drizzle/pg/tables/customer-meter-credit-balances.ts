/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash customer_meter_credit_balances: sha256:5cacf62a464841a1 */

import { sql } from "drizzle-orm";
import {
	bigint,
	check,
	foreignKey,
	index,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { customerSchema } from "./customers";
import { meterSchema } from "./meters";

export const customerMeterCreditBalanceSchema: any = pgTable(
	"customer_meter_credit_balances",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		customerId: uuid("customer_id").notNull(),
		meterId: uuid("meter_id").notNull(),
		available: bigint("available", { mode: "number" }).notNull().default(0),
		sequence: bigint("sequence", { mode: "number" }).notNull().default(0),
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
			name: "customer_meter_credit_balances_customer_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.meterId],
			foreignColumns: [meterSchema.id],
			name: "customer_meter_credit_balances_meter_fk",
		}).onDelete("restrict"),
		index("customer_meter_credit_balances_meter_idx").on(table.meterId),
		uniqueIndex("customer_meter_credit_balances_customer_meter_idx").on(
			table.customerId,
			table.meterId,
		),
		check(
			"customer_meter_credit_balances_available_check",
			sql.raw('"available" >= 0'),
		),
	],
);
