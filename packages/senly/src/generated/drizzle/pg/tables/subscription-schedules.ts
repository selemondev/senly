/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash subscription_schedules: sha256:0f0ecd2019edbe2d */

import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	foreignKey,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
	uuid,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { subscriptionScheduleStatus } from "../enums";
import { customerSchema } from "./customers";
import { paymentMethodSchema } from "./payment-methods";
import { priceSchema } from "./prices__products";
import { subscriptionSchema } from "./subscriptions";

export const subscriptionScheduleSchema: any = pgTable(
	"subscription_schedules",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		subscriptionId: uuid("subscription_id").notNull(),
		customerId: uuid("customer_id").notNull(),
		status: subscriptionScheduleStatus("status").notNull().default("PENDING"),
		scheduledAt: timestamp("scheduled_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}).notNull(),
		newPriceId: uuid("new_price_id"),
		newQuantity: integer("new_quantity"),
		newPaymentMethodId: uuid("new_payment_method_id"),
		cancelAtScheduledTime: boolean("cancel_at_scheduled_time")
			.notNull()
			.default(false),
		executedAt: timestamp("executed_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		failedAt: timestamp("failed_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		error: text("error"),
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
		foreignKey({
			columns: [table.subscriptionId],
			foreignColumns: [subscriptionSchema.id],
			name: "subscription_schedules_subscription_id_subscriptions_id_fk_0",
		}).onDelete("cascade"),
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "subscription_schedules_customer_id_customers_id_fk_1",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.newPriceId],
			foreignColumns: [priceSchema.id],
			name: "subscription_schedules_new_price_id_prices_id_fk_2",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.newPaymentMethodId],
			foreignColumns: [paymentMethodSchema.id],
			name: "subscription_schedules_new_payment_method_fk",
		}).onDelete("set null"),
		index("subscription_schedule_subscription_idx").on(table.subscriptionId),
		index("subscription_schedule_customer_idx").on(table.customerId),
		index("subscription_schedule_status_scheduled_idx").on(
			table.status,
			table.scheduledAt,
		),
		check(
			"subscription_schedule_has_change",
			sql.raw(
				'("new_price_id" IS NOT NULL) OR ("new_quantity" IS NOT NULL) OR ("new_payment_method_id" IS NOT NULL) OR ("cancel_at_scheduled_time" = true)',
			),
		),
		check(
			"subscription_schedule_quantity_positive",
			sql.raw('("new_quantity" IS NULL) OR ("new_quantity" > 0)'),
		),
	],
);
