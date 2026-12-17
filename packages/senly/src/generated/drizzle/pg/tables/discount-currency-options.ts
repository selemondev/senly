/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

import { sql } from "drizzle-orm";
import {
	bigint,
	check,
	foreignKey,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { discountSchema } from "./discounts";

export const discountCurrencyOptionSchema: any = pgTable(
	"discount_currency_options",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		discountId: uuid("discount_id").notNull(),
		currency: varchar("currency", { length: 3 }).notNull(),
		amountOff: bigint("amount_off", { mode: "number" }),
		minimumAmount: bigint("minimum_amount", { mode: "number" })
			.notNull()
			.default(0),
		maximumDiscountAmount: bigint("maximum_discount_amount", {
			mode: "number",
		})
			.notNull()
			.default(0),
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
			columns: [table.discountId],
			foreignColumns: [discountSchema.id],
			name: "discount_currency_options_discount_id_discounts_id_fk_0",
		}).onDelete("cascade"),
		uniqueIndex("discount_currency_options_discount_currency_idx").on(
			table.discountId,
			table.currency,
		),
		check(
			"discount_currency_options_currency_check",
			sql.raw("\"currency\" ~ '^[A-Z]{3}$'"),
		),
		check(
			"discount_currency_options_amount_off_check",
			sql.raw('("amount_off" IS NULL) OR ("amount_off" > 0)'),
		),
		check(
			"discount_currency_options_minimum_amount_check",
			sql.raw('"minimum_amount" >= 0'),
		),
		check(
			"discount_currency_options_maximum_discount_amount_check",
			sql.raw('"maximum_discount_amount" >= 0'),
		),
	],
);
