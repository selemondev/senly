/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash invoices: sha256:b86aad0d73509944 */
/* source-hash payment_intents: sha256:33906d708cf2ef96 */

import { sql } from "drizzle-orm";
import {
	bigint,
	boolean,
	check,
	foreignKey,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import {
	collectionMethodType,
	invoiceBillingReason,
	invoicePartialPayments,
	invoiceStatus,
	paymentIntentStatus,
} from "../enums";
import { customerSchema } from "./customers";
import { paymentAttemptSchema } from "./payment-attempts";
import { paymentMethodSchema } from "./payment-methods";
import { subscriptionSchema } from "./subscriptions";
import { testClockSchema } from "./test-clocks";

export const invoiceSchema: any = pgTable(
	"invoices",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		number: varchar("number", { length: 20 }),
		paymentIntentId: uuid("payment_intent_id"),
		customerId: uuid("customer_id").notNull(),
		subscriptionId: uuid("subscription_id"),
		paymentMethodId: uuid("payment_method_id"),
		status: invoiceStatus("status").notNull().default("DRAFT"),
		subtotal: bigint("subtotal", { mode: "number" }).notNull().default(0),
		tax: bigint("tax", { mode: "number" }).notNull().default(0),
		discount: bigint("discount", { mode: "number" }).notNull().default(0),
		total: bigint("total", { mode: "number" }).notNull().default(0),
		amountPaid: bigint("amount_paid", { mode: "number" }).notNull().default(0),
		amountDue: bigint("amount_due", { mode: "number" }).notNull().default(0),
		balanceApplied: bigint("balance_applied", { mode: "number" })
			.notNull()
			.default(0),
		amountCredited: bigint("amount_credited", { mode: "number" })
			.notNull()
			.default(0),
		taxCredited: bigint("tax_credited", { mode: "number" })
			.notNull()
			.default(0),
		currency: varchar("currency", { length: 3 }).notNull(),
		periodStart: timestamp("period_start", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		periodEnd: timestamp("period_end", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		dueDate: timestamp("due_date", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		collectionMethod: collectionMethodType("collection_method")
			.notNull()
			.default("CHARGE_AUTOMATICALLY"),
		autoAdvance: boolean("auto_advance").notNull().default(true),
		attemptCount: integer("attempt_count").notNull().default(0),
		nextPaymentAttempt: timestamp("next_payment_attempt", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		dunningStartedAt: timestamp("dunning_started_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		dunningRemindedAttempt: integer("dunning_reminded_attempt"),
		lastFailureCode: varchar("last_failure_code", { length: 100 }),
		prorationPurpose: varchar("proration_purpose", { length: 20 }),
		partialPayments: invoicePartialPayments("partial_payments"),
		customerName: varchar("customer_name", { length: 255 }),
		customerEmail: varchar("customer_email", { length: 255 }),
		customerPhone: varchar("customer_phone", { length: 20 }),
		paymentToken: varchar("payment_token", { length: 255 }),
		description: text("description"),
		metadata: jsonb("metadata"),
		externalReferences: jsonb("external_references"),
		finalizedAt: timestamp("finalized_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		paidAt: timestamp("paid_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		voidedAt: timestamp("voided_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		markedUncollectibleAt: timestamp("marked_uncollectible_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		testClockId: uuid("test_clock_id"),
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
		billingReason: invoiceBillingReason("billing_reason"),
		vatBasis: varchar("vat_basis", { length: 10 }),
	},
	(table) => [
		check("invoices_currency_check", sql.raw("\"currency\" ~ '^[A-Z]{3}$'")),
		foreignKey({
			columns: [table.paymentIntentId],
			foreignColumns: [paymentIntentSchema.id],
			name: "invoices_payment_intent_id_payment_intents_id_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "invoices_customer_id_customers_id_fk_0",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.subscriptionId],
			foreignColumns: [subscriptionSchema.id],
			name: "invoices_subscription_id_subscriptions_id_fk_1",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.paymentMethodId],
			foreignColumns: [paymentMethodSchema.id],
			name: "invoices_payment_method_id_payment_methods_id_fk_2",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.testClockId],
			foreignColumns: [testClockSchema.id],
			name: "invoices_test_clock_id_test_clocks_id_fk_0",
		}).onDelete("restrict"),
		index("invoices_customer_status_idx").on(table.customerId, table.status),
		index("invoices_payment_intent_idx").on(table.paymentIntentId),
		index("invoices_subscription_idx").on(table.subscriptionId),
		index("invoices_status_idx").on(table.status),
		index("invoices_customer_id_idx").on(table.customerId, table.id),
		index("invoices_due_date_idx").on(table.dueDate, table.status),
		index("invoices_next_attempt_idx").on(
			table.nextPaymentAttempt,
			table.status,
		),
		index("invoices_finalized_at_idx").on(table.finalizedAt),
		index("invoices_voided_at_idx").on(table.voidedAt),
		index("invoices_marked_uncollectible_at_idx").on(
			table.markedUncollectibleAt,
		),
		uniqueIndex("invoices_number_idx")
			.on(table.number)
			.where(sql.raw('"number" IS NOT NULL')),
		uniqueIndex("invoices_payment_token_idx")
			.on(table.paymentToken)
			.where(sql.raw('"payment_token" IS NOT NULL')),
		uniqueIndex("invoices_subscription_period_idx")
			.on(table.subscriptionId, table.periodStart)
			.where(
				sql.raw(
					'("subscription_id" IS NOT NULL) AND ("period_start" IS NOT NULL) AND ("status" != \'VOID\') AND ("proration_purpose" IS NULL)',
				),
			),
		check("invoices_subtotal_non_negative_check", sql.raw('"subtotal" >= 0')),
		check("invoices_tax_non_negative_check", sql.raw('"tax" >= 0')),
		check("invoices_discount_non_negative_check", sql.raw('"discount" >= 0')),
		check("invoices_total_non_negative_check", sql.raw('"total" >= 0')),
		check(
			"invoices_amount_due_non_negative_check",
			sql.raw('"amount_due" >= 0'),
		),
		check(
			"invoices_amount_paid_check",
			sql.raw('("amount_paid" >= 0) AND ("amount_paid" <= "total")'),
		),
		check(
			"invoices_number_check",
			sql.raw(
				'(("finalized_at" IS NOT NULL) != true) OR (("number" IS NOT NULL))',
			),
		),
		check(
			"invoices_balance_applied_non_negative_check",
			sql.raw('"balance_applied" >= 0'),
		),
		check(
			"invoices_amount_credited_non_negative_check",
			sql.raw('"amount_credited" >= 0'),
		),
		check(
			"invoices_tax_credited_non_negative_check",
			sql.raw('"tax_credited" >= 0'),
		),
		check(
			"invoices_period_range_check",
			sql.raw(
				'("period_start" IS NULL) OR ("period_end" IS NULL) OR ("period_start" < "period_end")',
			),
		),
		index("invoices_test_clock_idx").on(table.testClockId),
	],
);

export const paymentIntentSchema: any = pgTable(
	"payment_intents",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		customerId: uuid("customer_id").notNull(),
		amount: bigint("amount", { mode: "number" }).notNull(),
		currency: varchar("currency", { length: 3 }).notNull(),
		status: paymentIntentStatus("status")
			.notNull()
			.default("REQUIRES_CONFIRMATION"),
		subscriptionId: uuid("subscription_id"),
		invoiceId: uuid("invoice_id"),
		idempotencyKey: varchar("idempotency_key", { length: 255 }),
		description: text("description"),
		metadata: jsonb("metadata"),
		completedAt: timestamp("completed_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		canceledAt: timestamp("canceled_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		testClockId: uuid("test_clock_id"),
		latestAttemptId: uuid("latest_attempt_id"),
		amountReceived: bigint("amount_received", { mode: "number" })
			.notNull()
			.default(0),
		reconciliationRequiredAt: timestamp("reconciliation_required_at", {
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
			"payment_intents_currency_check",
			sql.raw("\"currency\" ~ '^[A-Z]{3}$'"),
		),
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "payment_intents_customer_id_customers_id_fk_0",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.subscriptionId],
			foreignColumns: [subscriptionSchema.id],
			name: "payment_intents_subscription_id_subscriptions_id_fk_1",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.invoiceId],
			foreignColumns: [invoiceSchema.id],
			name: "payment_intents_invoice_id_invoices_id_fk_2",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.testClockId],
			foreignColumns: [testClockSchema.id],
			name: "payment_intents_test_clock_id_test_clocks_id_fk_0",
		}).onDelete("restrict"),
		index("payment_intent_customer_idx").on(table.customerId),
		index("payment_intent_status_idx").on(table.status, table.createdAt),
		index("payment_intent_status_updated_idx").on(
			table.status,
			table.updatedAt,
		),
		index("payment_intent_status_completed_idx").on(
			table.status,
			table.completedAt,
		),
		index("payment_intent_invoice_idx").on(table.invoiceId),
		index("payment_intent_subscription_idx").on(table.subscriptionId),
		index("payment_intent_customer_status_idx").on(
			table.customerId,
			table.status,
		),
		uniqueIndex("payment_intent_idempotency_key_idx")
			.on(table.idempotencyKey)
			.where(sql.raw('"idempotency_key" IS NOT NULL')),
		uniqueIndex("payment_intent_open_invoice_idx")
			.on(table.invoiceId)
			.where(
				sql.raw(
					"(\"invoice_id\" IS NOT NULL) AND (\"status\" IN ('REQUIRES_CONFIRMATION', 'PROCESSING', 'REQUIRES_ACTION'))",
				),
			),
		check("payment_intent_amount_check", sql.raw('"amount" > 0')),
		check(
			"payment_intent_amount_received_check",
			sql.raw('"amount_received" >= 0'),
		),
		check(
			"payment_intent_completed_at_check",
			sql.raw(
				'(("status" = \'SUCCEEDED\') != true) OR (("completed_at" IS NOT NULL))',
			),
		),
		check(
			"payment_intent_canceled_at_check",
			sql.raw(
				'(("status" = \'CANCELED\') != true) OR (("canceled_at" IS NOT NULL))',
			),
		),
		index("payment_intents_test_clock_idx").on(table.testClockId),
		index("payment_intent_latest_attempt_idx").on(table.latestAttemptId),
		foreignKey({
			columns: [table.latestAttemptId],
			foreignColumns: [paymentAttemptSchema.id],
			name: "payment_intent_latest_attempt_fk",
		}).onDelete("restrict"),
	],
);
