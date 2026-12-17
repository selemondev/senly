/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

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

import { customerMeterCreditConsumptionSchema } from "./customer-meter-credit-consumptions";
import { customerMeterCreditSchema } from "./customer-meter-credits";
import { customerSchema } from "./customers";
import { meterSchema } from "./meters";

export const customerMeterCreditAllocationSchema: any = pgTable(
	"customer_meter_credit_allocations",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		consumptionId: uuid("consumption_id").notNull(),
		customerMeterCreditId: uuid("customer_meter_credit_id").notNull(),
		customerId: uuid("customer_id").notNull(),
		meterId: uuid("meter_id").notNull(),
		amount: bigint("amount", { mode: "number" }).notNull(),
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
			columns: [table.consumptionId],
			foreignColumns: [customerMeterCreditConsumptionSchema.id],
			name: "customer_meter_credit_allocations_consumption_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.customerMeterCreditId],
			foreignColumns: [customerMeterCreditSchema.id],
			name: "customer_meter_credit_allocations_credit_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "customer_meter_credit_allocations_customer_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.meterId],
			foreignColumns: [meterSchema.id],
			name: "customer_meter_credit_allocations_meter_fk",
		}).onDelete("restrict"),
		index("customer_meter_credit_allocations_credit_idx").on(
			table.customerMeterCreditId,
		),
		uniqueIndex("customer_meter_credit_allocations_consumption_credit_idx").on(
			table.consumptionId,
			table.customerMeterCreditId,
		),
		check(
			"customer_meter_credit_allocations_amount_check",
			sql.raw('"amount" > 0'),
		),
	],
);
