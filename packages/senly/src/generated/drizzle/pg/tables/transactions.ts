/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash transactions: sha256:38e22805fb18d56e */

import { sql } from "drizzle-orm";
import {
	bigint,
	check,
	foreignKey,
	index,
	jsonb,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { transactionStatus, transactionType } from "../enums";
import { customerSchema } from "./customers";
import { paymentIntentSchema } from "./invoices__payment-intents";

export const transactionSchema: any = pgTable(
	"transactions",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		customerId: uuid("customer_id").notNull(),
		paymentIntentId: uuid("payment_intent_id").notNull(),
		amount: bigint("amount", { mode: "number" }).notNull(),
		currency: varchar("currency", { length: 3 }).notNull(),
		type: transactionType("type").notNull().default("PAYMENT"),
		status: transactionStatus("status").notNull().default("PENDING"),
		provider: varchar("provider", { length: 50 }).notNull(),
		providerReference: varchar("provider_reference", { length: 255 }).notNull(),
		providerMetadata: jsonb("provider_metadata"),
		description: text("description"),
		metadata: jsonb("metadata"),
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
		check(
			"transactions_currency_check",
			sql.raw("\"currency\" ~ '^[A-Z]{3}$'"),
		),
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "transactions_customer_id_customers_id_fk_0",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.paymentIntentId],
			foreignColumns: [paymentIntentSchema.id],
			name: "transactions_payment_intent_id_payment_intents_id_fk_1",
		}).onDelete("restrict"),
		index("transactions_customer_idx").on(table.customerId, table.createdAt),
		index("transactions_payment_intent_idx").on(table.paymentIntentId),
		index("transactions_status_idx").on(table.status, table.createdAt),
		index("transactions_customer_type_status_idx").on(
			table.customerId,
			table.type,
			table.status,
		),
		uniqueIndex("transactions_provider_reference_key").on(
			table.provider,
			table.providerReference,
		),
		check("transactions_amount_check", sql.raw('"amount" > 0')),
	],
);
