/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash subscriptions: sha256:b292d929eec5c420 */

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
	timestamp,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import {
	collectionMethodType,
	subscriptionStatusType,
	trialMissingPaymentMethodType,
} from "../enums";
import { customerSchema } from "./customers";
import { discountSchema } from "./discounts";
import { paymentMethodSchema } from "./payment-methods";
import { testClockSchema } from "./test-clocks";

export const subscriptionSchema: any = pgTable(
	"subscriptions",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		customerId: uuid("customer_id").notNull(),
		paymentMethodId: uuid("payment_method_id"),
		discountId: uuid("discount_id"),
		additionalDiscountIds: jsonb("additional_discount_ids")
			.notNull()
			.default([]),
		status: subscriptionStatusType("status").notNull().default("INCOMPLETE"),
		currentPeriodStart: timestamp("current_period_start", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}).notNull(),
		currentPeriodEnd: timestamp("current_period_end", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}).notNull(),
		trialStart: timestamp("trial_start", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		trialEnd: timestamp("trial_end", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
		canceledAt: timestamp("canceled_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		cancelAt: timestamp("cancel_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		collectionMethod: collectionMethodType("collection_method")
			.notNull()
			.default("CHARGE_AUTOMATICALLY"),
		daysUntilDue: integer("days_until_due"),
		endedAt: timestamp("ended_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		pendingProrationAdjustment: bigint("pending_proration_adjustment", {
			mode: "number",
		})
			.notNull()
			.default(0),
		pendingProrationTax: bigint("pending_proration_tax", { mode: "number" })
			.notNull()
			.default(0),
		metadata: jsonb("metadata"),
		testClockId: uuid("test_clock_id"),
		currency: varchar("currency", { length: 3 }).notNull(),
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
		pausedAt: timestamp("paused_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		resumesAt: timestamp("resumes_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		resumeProratedPeriodEnd: timestamp("resume_prorated_period_end", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		billingCycleAnchor: timestamp("billing_cycle_anchor", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		billingTimeZone: varchar("billing_time_zone", { length: 64 })
			.notNull()
			.default("UTC"),
		finalInvoiceDueAt: timestamp("final_invoice_due_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		trialReminderSentFor: timestamp("trial_reminder_sent_for", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		renewalReminderSentFor: timestamp("renewal_reminder_sent_for", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		trialMissingPaymentMethod: trialMissingPaymentMethodType(
			"trial_missing_payment_method",
		)
			.notNull()
			.default("CREATE_INVOICE"),
		usageInvoiceDueAt: timestamp("usage_invoice_due_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		usagePeriodStart: timestamp("usage_period_start", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		usagePeriodEnd: timestamp("usage_period_end", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		billingThresholdAmountGte: bigint("billing_threshold_amount_gte", {
			mode: "number",
		}),
		dunning: jsonb("dunning"),
	},
	(table) => [
		check(
			"subscriptions_currency_check",
			sql.raw("\"currency\" ~ '^[A-Z]{3}$'"),
		),
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "subscriptions_customer_id_customers_id_fk_0",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.paymentMethodId],
			foreignColumns: [paymentMethodSchema.id],
			name: "subscriptions_payment_method_id_payment_methods_id_fk_1",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.discountId],
			foreignColumns: [discountSchema.id],
			name: "subscriptions_discount_id_discounts_id_fk_2",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.testClockId],
			foreignColumns: [testClockSchema.id],
			name: "subscriptions_test_clock_id_test_clocks_id_fk_0",
		}).onDelete("restrict"),
		index("subscriptions_customer_status_idx").on(
			table.customerId,
			table.status,
		),
		index("subscriptions_resumes_at_idx").on(table.resumesAt, table.status),
		index("subscriptions_status_idx").on(table.status),
		index("subscriptions_discount_status_idx").on(
			table.discountId,
			table.status,
		),
		index("subscriptions_payment_method_idx").on(table.paymentMethodId),
		index("subscriptions_period_end_idx").on(
			table.currentPeriodEnd,
			table.status,
		),
		index("subscriptions_trial_end_idx").on(table.trialEnd, table.status),
		check(
			"subscriptions_collection_method_days_check",
			sql.raw(
				'(("collection_method" = \'SEND_INVOICE\') AND ("days_until_due" IS NOT NULL) AND ("days_until_due" > 0)) OR ("collection_method" = \'CHARGE_AUTOMATICALLY\')',
			),
		),
		check(
			"subscriptions_period_range_check",
			sql.raw('"current_period_start" < "current_period_end"'),
		),
		check(
			"subscriptions_trial_range_check",
			sql.raw(
				'("trial_start" IS NULL) OR ("trial_end" IS NULL) OR ("trial_start" < "trial_end")',
			),
		),
		index("subscriptions_test_clock_idx").on(table.testClockId),
	],
);
