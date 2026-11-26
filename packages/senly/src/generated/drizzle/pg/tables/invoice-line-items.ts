/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash invoice_line_items: sha256:566b92cd58f49ad0 */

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
	uuid,
	varchar,
} from "drizzle-orm/pg-core";

import { discountSchema } from "./discounts";
import { invoiceSchema } from "./invoices__payment-intents";
import { meterSchema } from "./meters";
import { priceSchema } from "./prices__products";
import { subscriptionItemSchema } from "./subscription-items";

export const invoiceLineItemSchema: any = pgTable(
	"invoice_line_items",
	{
		id: bigint("id", { mode: "number" }).primaryKey().notNull(),
		invoiceId: uuid("invoice_id").notNull(),
		subscriptionItemId: uuid("subscription_item_id"),
		priceId: uuid("price_id"),
		meterId: uuid("meter_id"),
		discountId: uuid("discount_id"),
		description: text("description").notNull(),
		quantity: bigint("quantity", { mode: "number" }).notNull(),
		unitAmount: bigint("unit_amount", { mode: "number" }).notNull(),
		amount: bigint("amount", { mode: "number" }).notNull(),
		discountAmount: bigint("discount_amount", { mode: "number" })
			.notNull()
			.default(0),
		taxAmount: bigint("tax_amount", { mode: "number" }).notNull().default(0),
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
		metadata: jsonb("metadata"),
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
			"invoice_line_items_currency_check",
			sql.raw("\"currency\" ~ '^[A-Z]{3}$'"),
		),
		foreignKey({
			columns: [table.invoiceId],
			foreignColumns: [invoiceSchema.id],
			name: "invoice_line_items_invoice_id_invoices_id_fk_0",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.subscriptionItemId],
			foreignColumns: [subscriptionItemSchema.id],
			name: "invoice_line_items_subscription_item_id_fk",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.priceId],
			foreignColumns: [priceSchema.id],
			name: "invoice_line_items_price_id_prices_id_fk_2",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.discountId],
			foreignColumns: [discountSchema.id],
			name: "invoice_line_items_discount_id_discounts_id_fk_3",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.meterId],
			foreignColumns: [meterSchema.id],
			name: "invoice_line_items_meter_id_meters_id_fk_4",
		}).onDelete("set null"),
		index("invoice_line_items_invoice_idx").on(table.invoiceId),
		index("invoice_line_items_subscription_item_idx").on(
			table.subscriptionItemId,
		),
		index("invoice_line_items_price_idx").on(table.priceId),
		check("invoice_line_items_quantity_check", sql.raw('"quantity" >= 0')),
	],
);
