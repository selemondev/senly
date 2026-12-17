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
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { customerMeterCreditSchema } from "./customer-meter-credits";
import { customerSchema } from "./customers";
import { meterSchema } from "./meters";

export const customerMeterCreditAdjustmentSchema: any = pgTable(
	"customer_meter_credit_adjustments",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		customerId: uuid("customer_id").notNull(),
		meterId: uuid("meter_id").notNull(),
		customerMeterCreditId: uuid("customer_meter_credit_id").notNull(),
		amount: bigint("amount", { mode: "number" }).notNull(),
		balanceSequence: bigint("balance_sequence", { mode: "number" }).notNull(),
		reason: varchar("reason", { length: 50 }).notNull(),
		idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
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
			name: "customer_meter_credit_adjustments_customer_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.meterId],
			foreignColumns: [meterSchema.id],
			name: "customer_meter_credit_adjustments_meter_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.customerMeterCreditId],
			foreignColumns: [customerMeterCreditSchema.id],
			name: "customer_meter_credit_adjustments_credit_fk",
		}).onDelete("restrict"),
		index("customer_meter_credit_adjustments_customer_meter_idx").on(
			table.customerId,
			table.meterId,
			table.createdAt,
		),
		index("customer_meter_credit_adjustments_credit_idx").on(
			table.customerMeterCreditId,
		),
		uniqueIndex("customer_meter_credit_adjustments_idempotency_idx").on(
			table.idempotencyKey,
		),
		check(
			"customer_meter_credit_adjustments_amount_check",
			sql.raw('"amount" != 0'),
		),
		check(
			"customer_meter_credit_adjustments_reason_check",
			sql.raw(
				"(\"reason\" = 'benefit_grant_revoked') OR (\"reason\" = 'benefit_grant_restored') OR (\"reason\" = 'invoice_voided') OR (\"reason\" = 'credit_expired')",
			),
		),
	],
);
