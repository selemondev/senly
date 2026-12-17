/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash checkout_sessions: sha256:8cec3c572404277a */

import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	foreignKey,
	index,
	integer,
	jsonb,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { checkoutSession, checkoutSessionStatus } from "../enums";
import { customerSchema } from "./customers";
import { discountCodeSchema } from "./discount-codes";
import { discountSchema } from "./discounts";
import { paymentIntentSchema } from "./invoices__payment-intents";
import { paymentLinkSchema } from "./payment-links";
import { subscriptionSchema } from "./subscriptions";
import { testClockSchema } from "./test-clocks";

export const checkoutSessionSchema: any = pgTable(
	"checkout_sessions",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		customerId: uuid("customer_id").notNull(),
		customerEmail: varchar("customer_email", { length: 255 }).notNull(),
		agentOrderId: uuid("agent_order_id"),
		mode: checkoutSession("mode").notNull().default("PAYMENT"),
		status: checkoutSessionStatus("status").notNull().default("OPEN"),
		successUrl: varchar("success_url", { length: 2048 }),
		cancelUrl: varchar("cancel_url", { length: 2048 }),
		publicToken: varchar("public_token", { length: 255 }),
		checkoutPath: varchar("checkout_path", { length: 2048 }),
		checkoutUrl: varchar("checkout_url", { length: 2048 }),
		paymentIntentId: uuid("payment_intent_id"),
		subscriptionId: uuid("subscription_id"),
		paymentLinkId: uuid("payment_link_id"),
		discountId: uuid("discount_id"),
		discountCodeId: uuid("discount_code_id"),
		additionalDiscounts: jsonb("additional_discounts").notNull().default([]),
		allowPromotionCodes: boolean("allow_promotion_codes")
			.notNull()
			.default(false),
		trialPeriodDays: integer("trial_period_days"),
		expiresAt: timestamp("expires_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}).notNull(),
		completedAt: timestamp("completed_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		metadata: jsonb("metadata"),
		internalMetadata: jsonb("internal_metadata"),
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
	},
	(table) => [
		check(
			"checkout_sessions_currency_check",
			sql.raw("\"currency\" ~ '^[A-Z]{3}$'"),
		),
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "checkout_sessions_customer_id_customers_id_fk_0",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.paymentIntentId],
			foreignColumns: [paymentIntentSchema.id],
			name: "checkout_sessions_payment_intent_id_payment_intents_id_fk_1",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.subscriptionId],
			foreignColumns: [subscriptionSchema.id],
			name: "checkout_sessions_subscription_id_subscriptions_id_fk_2",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.paymentLinkId],
			foreignColumns: [paymentLinkSchema.id],
			name: "checkout_sessions_payment_link_id_payment_links_id_fk_3",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.discountId],
			foreignColumns: [discountSchema.id],
			name: "checkout_sessions_discount_id_discounts_id_fk_4",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.discountCodeId],
			foreignColumns: [discountCodeSchema.id],
			name: "checkout_sessions_discount_code_fk",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.testClockId],
			foreignColumns: [testClockSchema.id],
			name: "checkout_sessions_test_clock_id_test_clocks_id_fk_0",
		}).onDelete("restrict"),
		index("checkout_session_customer_idx").on(table.customerId),
		index("checkout_session_status_idx").on(table.status),
		index("checkout_session_expires_at_idx").on(table.expiresAt, table.status),
		index("checkout_session_payment_link_idx").on(
			table.paymentLinkId,
			table.status,
			table.expiresAt,
		),
		uniqueIndex("checkout_session_public_token_idx")
			.on(table.publicToken)
			.where(sql.raw('"public_token" IS NOT NULL')),
		uniqueIndex("checkout_session_agent_order_idx")
			.on(table.agentOrderId)
			.where(sql.raw('"agent_order_id" IS NOT NULL')),
		check(
			"checkout_session_completed_at_check",
			sql.raw(
				'(("status" = \'COMPLETE\') != true) OR (("completed_at" IS NOT NULL))',
			),
		),
		check(
			"checkout_session_link_fields_check",
			sql.raw(
				'(("public_token" IS NULL) AND ("checkout_path" IS NULL) AND ("checkout_url" IS NULL)) OR (("public_token" IS NOT NULL) AND ("checkout_path" IS NOT NULL) AND ("checkout_url" IS NOT NULL))',
			),
		),
		index("checkout_sessions_test_clock_idx").on(table.testClockId),
	],
);
