/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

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

import { customerBalanceTransactionType } from "../enums";
import { customerSchema } from "./customers";
import {
	invoiceSchema,
	paymentIntentSchema,
} from "./invoices__payment-intents";
import { paymentReceiptSchema } from "./payment-receipts";
import { payoutSchema } from "./payouts";
import { refundSchema } from "./refunds";
import { subscriptionSchema } from "./subscriptions";

export const customerBalanceTransactionSchema: any = pgTable(
	"customer_balance_transactions",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		customerId: uuid("customer_id").notNull(),
		amount: bigint("amount", { mode: "number" }).notNull(),
		endingBalance: bigint("ending_balance", { mode: "number" }).notNull(),
		type: customerBalanceTransactionType("type").notNull(),
		currency: varchar("currency", { length: 3 }).notNull(),
		description: text("description"),
		metadata: jsonb("metadata"),
		idempotencyKey: varchar("idempotency_key", { length: 255 }),
		invoiceId: uuid("invoice_id"),
		subscriptionId: uuid("subscription_id"),
		paymentReceiptId: uuid("payment_receipt_id"),
		paymentIntentId: uuid("payment_intent_id"),
		refundId: uuid("refund_id"),
		payoutId: uuid("payout_id"),
		createdAt: timestamp("created_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		})
			.notNull()
			.defaultNow(),
	},
	(table) => [
		check(
			"customer_balance_transactions_currency_check",
			sql.raw("\"currency\" ~ '^[A-Z]{3}$'"),
		),
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "customer_balance_transactions_customer_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.invoiceId],
			foreignColumns: [invoiceSchema.id],
			name: "customer_balance_transactions_invoice_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.subscriptionId],
			foreignColumns: [subscriptionSchema.id],
			name: "customer_balance_transactions_subscription_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.paymentReceiptId],
			foreignColumns: [paymentReceiptSchema.id],
			name: "customer_balance_transactions_payment_receipt_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.paymentIntentId],
			foreignColumns: [paymentIntentSchema.id],
			name: "customer_balance_transactions_payment_intent_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.refundId],
			foreignColumns: [refundSchema.id],
			name: "customer_balance_transactions_refund_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.payoutId],
			foreignColumns: [payoutSchema.id],
			name: "customer_balance_transactions_payout_fk",
		}).onDelete("restrict"),
		index("customer_balance_transactions_customer_idx").on(
			table.customerId,
			table.createdAt,
			table.id,
		),
		index("cbt_invoice_idx").on(table.invoiceId),
		uniqueIndex("cbt_proration_subscription_idx")
			.on(table.subscriptionId)
			.where(sql.raw("\"type\" = 'PRORATION_CREDIT'")),
		uniqueIndex("cbt_payment_receipt_idx")
			.on(table.paymentReceiptId)
			.where(sql.raw("\"type\" = 'PAYMENT_RECEIPT'")),
		uniqueIndex("cbt_refund_idx")
			.on(table.refundId)
			.where(sql.raw("\"type\" = 'REFUND'")),
		uniqueIndex("cbt_refund_returned_idx")
			.on(table.refundId)
			.where(sql.raw("\"type\" = 'REFUND_RETURNED'")),
		uniqueIndex("cbt_refund_reclaimed_idx")
			.on(table.refundId)
			.where(sql.raw("\"type\" = 'REFUND_RECLAIMED'")),
		uniqueIndex("cbt_payout_idx")
			.on(table.payoutId)
			.where(sql.raw("\"type\" = 'PAYOUT'")),
		uniqueIndex("cbt_payout_returned_idx")
			.on(table.payoutId)
			.where(sql.raw("\"type\" = 'PAYOUT_RETURNED'")),
		uniqueIndex("cbt_payout_reclaimed_idx")
			.on(table.payoutId)
			.where(sql.raw("\"type\" = 'PAYOUT_RECLAIMED'")),
		uniqueIndex("cbt_idempotency_idx")
			.on(table.customerId, table.idempotencyKey)
			.where(sql.raw('"idempotency_key" IS NOT NULL')),
		check(
			"customer_balance_transactions_amount_check",
			sql.raw('"amount" != 0'),
		),
		check(
			"customer_balance_transactions_ending_balance_check",
			sql.raw('"ending_balance" >= 0'),
		),
	],
);
