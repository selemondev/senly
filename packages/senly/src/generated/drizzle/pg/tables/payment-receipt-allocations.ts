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

import { paymentIntentSchema } from "./invoices__payment-intents";
import { paymentAttemptSchema } from "./payment-attempts";
import { paymentReceiptSchema } from "./payment-receipts";

export const paymentReceiptAllocationSchema: any = pgTable(
	"payment_receipt_allocations",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		receiptId: uuid("receipt_id").notNull(),
		paymentIntentId: uuid("payment_intent_id").notNull(),
		attemptId: uuid("attempt_id"),
		amount: bigint("amount", { mode: "number" }).notNull(),
		currency: varchar("currency", { length: 3 }).notNull(),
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
			columns: [table.receiptId],
			foreignColumns: [paymentReceiptSchema.id],
			name: "payment_receipt_allocations_receipt_id_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.paymentIntentId],
			foreignColumns: [paymentIntentSchema.id],
			name: "payment_receipt_allocations_payment_intent_id_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.attemptId],
			foreignColumns: [paymentAttemptSchema.id],
			name: "payment_receipt_allocations_attempt_id_fk",
		}).onDelete("restrict"),
		uniqueIndex("payment_receipt_allocations_receipt_intent_idx").on(
			table.receiptId,
			table.paymentIntentId,
		),
		index("payment_receipt_allocations_intent_idx").on(table.paymentIntentId),
		index("payment_receipt_allocations_attempt_idx").on(table.attemptId),
		check("payment_receipt_allocations_amount_check", sql.raw('"amount" > 0')),
		check(
			"payment_receipt_allocations_currency_check",
			sql.raw("\"currency\" ~ '^[A-Z]{3}$'"),
		),
	],
);
