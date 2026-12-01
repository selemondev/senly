/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash discount_redemptions: sha256:08989d474dfffea7 */

import { sql } from "drizzle-orm";
import {
	bigint,
	check,
	foreignKey,
	index,
	pgTable,
	timestamp,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { customerSchema } from "./customers";
import { discountCodeSchema } from "./discount-codes";
import { discountSchema } from "./discounts";
import { invoiceSchema } from "./invoices__payment-intents";
import { subscriptionSchema } from "./subscriptions";

export const discountRedemptionSchema: any = pgTable(
	"discount_redemptions",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		discountId: uuid("discount_id").notNull(),
		customerId: uuid("customer_id").notNull(),
		invoiceId: uuid("invoice_id"),
		subscriptionId: uuid("subscription_id"),
		discountCodeId: uuid("discount_code_id"),
		discountAmount: bigint("discount_amount", { mode: "number" }).notNull(),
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
		check(
			"discount_redemptions_currency_check",
			sql.raw("\"currency\" ~ '^[A-Z]{3}$'"),
		),
		foreignKey({
			columns: [table.discountId],
			foreignColumns: [discountSchema.id],
			name: "discount_redemptions_discount_id_discounts_id_fk_0",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "discount_redemptions_customer_id_customers_id_fk_1",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.invoiceId],
			foreignColumns: [invoiceSchema.id],
			name: "discount_redemptions_invoice_id_invoices_id_fk_2",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.subscriptionId],
			foreignColumns: [subscriptionSchema.id],
			name: "discount_redemptions_subscription_id_subscriptions_id_fk_3",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.discountCodeId],
			foreignColumns: [discountCodeSchema.id],
			name: "discount_redemptions_discount_code_fk",
		}).onDelete("restrict"),
		index("discount_redemptions_discount_code_idx").on(table.discountCodeId),
		index("discount_redemptions_discount_idx").on(table.discountId),
		index("discount_redemptions_customer_idx").on(table.customerId),
		index("discount_redemptions_discount_customer_idx").on(
			table.discountId,
			table.customerId,
		),
		index("discount_redemptions_subscription_idx").on(table.subscriptionId),
	],
);
