/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash customer_meter_credit_consumptions: sha256:919f407346835242 */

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

import { customerSchema } from "./customers";
import { invoiceSchema } from "./invoices__payment-intents";
import { meterSchema } from "./meters";

export const customerMeterCreditConsumptionSchema: any = pgTable(
	"customer_meter_credit_consumptions",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		customerId: uuid("customer_id").notNull(),
		meterId: uuid("meter_id").notNull(),
		invoiceId: uuid("invoice_id").notNull(),
		amount: bigint("amount", { mode: "number" }).notNull(),
		balanceSequence: bigint("balance_sequence", { mode: "number" })
			.notNull()
			.default(0),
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
			name: "customer_meter_credit_consumptions_customer_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.meterId],
			foreignColumns: [meterSchema.id],
			name: "customer_meter_credit_consumptions_meter_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.invoiceId],
			foreignColumns: [invoiceSchema.id],
			name: "customer_meter_credit_consumptions_invoice_fk",
		}).onDelete("restrict"),
		index("customer_meter_credit_consumptions_customer_meter_idx").on(
			table.customerId,
			table.meterId,
			table.createdAt,
		),
		index("customer_meter_credit_consumptions_invoice_idx").on(table.invoiceId),
		uniqueIndex("customer_meter_credit_consumptions_idempotency_idx").on(
			table.idempotencyKey,
		),
		check(
			"customer_meter_credit_consumptions_amount_check",
			sql.raw('"amount" > 0'),
		),
	],
);
