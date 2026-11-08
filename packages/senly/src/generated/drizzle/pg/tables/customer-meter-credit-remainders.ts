/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

import { sql } from "drizzle-orm";
import {
	bigint,
	check,
	foreignKey,
	index,
	integer,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { customerMeterCreditSchema } from "./customer-meter-credits";
import { customerSchema } from "./customers";
import { meterSchema } from "./meters";
import { testClockSchema } from "./test-clocks";

export const customerMeterCreditRemainderSchema: any = pgTable(
	"customer_meter_credit_remainders",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		customerMeterCreditId: uuid("customer_meter_credit_id").notNull(),
		customerId: uuid("customer_id").notNull(),
		meterId: uuid("meter_id").notNull(),
		testClockId: uuid("test_clock_id"),
		remaining: bigint("remaining", { mode: "number" }).notNull().default(0),
		revoked: bigint("revoked", { mode: "number" }).notNull().default(0),
		restores: integer("restores").notNull().default(0),
		balanceSequence: bigint("balance_sequence", { mode: "number" }).notNull(),
		expiresAt: timestamp("expires_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		expiryDueAt: timestamp("expiry_due_at", {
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
		foreignKey({
			columns: [table.customerMeterCreditId],
			foreignColumns: [customerMeterCreditSchema.id],
			name: "customer_meter_credit_remainders_credit_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "customer_meter_credit_remainders_customer_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.meterId],
			foreignColumns: [meterSchema.id],
			name: "customer_meter_credit_remainders_meter_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.testClockId],
			foreignColumns: [testClockSchema.id],
			name: "customer_meter_credit_remainders_test_clock_fk",
		}).onDelete("restrict"),
		index("customer_meter_credit_remainders_customer_meter_idx").on(
			table.customerId,
			table.meterId,
			table.remaining,
		),
		index("customer_meter_credit_remainders_expiry_due_idx").on(
			table.testClockId,
			table.expiryDueAt,
		),
		uniqueIndex("customer_meter_credit_remainders_credit_idx").on(
			table.customerMeterCreditId,
		),
		check(
			"customer_meter_credit_remainders_remaining_check",
			sql.raw('"remaining" >= 0'),
		),
		check(
			"customer_meter_credit_remainders_revoked_check",
			sql.raw('"revoked" >= 0'),
		),
		check(
			"customer_meter_credit_remainders_restores_check",
			sql.raw('"restores" >= 0'),
		),
	],
);
