/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash customer_meter_credits: sha256:6bcd3fc89ebe4a8d */

import { sql } from "drizzle-orm";
import {
	bigint,
	check,
	foreignKey,
	index,
	pgTable,
	text,
	timestamp,
	uuid,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { benefitGrantSchema } from "./benefit-grants";
import { customerSchema } from "./customers";
import { meterSchema } from "./meters";

export const customerMeterCreditSchema: any = pgTable(
	"customer_meter_credits",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		customerId: uuid("customer_id").notNull(),
		meterId: uuid("meter_id").notNull(),
		amount: bigint("amount", { mode: "number" }).notNull(),
		balanceSequence: bigint("balance_sequence", { mode: "number" })
			.notNull()
			.default(0),
		benefitGrantId: uuid("benefit_grant_id"),
		description: text("description"),
		expiresAt: timestamp("expires_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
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
			name: "customer_meter_credits_customer_id_customers_id_fk_0",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.meterId],
			foreignColumns: [meterSchema.id],
			name: "customer_meter_credits_meter_id_meters_id_fk_1",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.benefitGrantId],
			foreignColumns: [benefitGrantSchema.id],
			name: "customer_meter_credits_benefit_grant_id_benefit_grants_id_fk_2",
		}).onDelete("set null"),
		index("customer_meter_credits_customer_meter_idx").on(
			table.customerId,
			table.meterId,
		),
		index("customer_meter_credits_benefit_grant_idx").on(table.benefitGrantId),
		check("customer_meter_credits_amount_check", sql.raw('"amount" > 0')),
	],
);
