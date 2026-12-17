/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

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

import { checkoutSession } from "../enums";
import { testClockSchema } from "./test-clocks";

export const paymentLinkSchema: any = pgTable(
	"payment_links",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		publicToken: varchar("public_token", { length: 255 }).notNull(),
		mode: checkoutSession("mode").notNull(),
		active: boolean("active").notNull().default(true),
		lineItems: jsonb("line_items").notNull(),
		successUrl: varchar("success_url", { length: 2048 }).notNull(),
		cancelUrl: varchar("cancel_url", { length: 2048 }).notNull(),
		checkoutBaseUrl: varchar("checkout_base_url", { length: 2048 }).notNull(),
		checkoutPath: varchar("checkout_path", { length: 2048 }),
		url: varchar("url", { length: 2048 }).notNull(),
		allowPromotionCodes: boolean("allow_promotion_codes")
			.notNull()
			.default(false),
		trialPeriodDays: integer("trial_period_days"),
		purchaseLimit: integer("purchase_limit"),
		endsAt: timestamp("ends_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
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
		}).notNull(),
	},
	(table) => [
		check(
			"payment_links_currency_check",
			sql.raw("\"currency\" ~ '^[A-Z]{3}$'"),
		),
		foreignKey({
			columns: [table.testClockId],
			foreignColumns: [testClockSchema.id],
			name: "payment_links_test_clock_id_test_clocks_id_fk_0",
		}).onDelete("restrict"),
		uniqueIndex("payment_links_public_token_idx").on(table.publicToken),
		index("payment_links_active_idx").on(table.active),
	],
);
