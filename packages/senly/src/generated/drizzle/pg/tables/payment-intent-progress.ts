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
	uuid,
} from "drizzle-orm/pg-core";

import { paymentIntentSchema } from "./invoices__payment-intents";
import { paymentAttemptSchema } from "./payment-attempts";

export const paymentIntentProgressSchema: any = pgTable(
	"payment_intent_progress",
	{
		paymentIntentId: uuid("payment_intent_id").primaryKey().notNull(),
		latestAttemptId: uuid("latest_attempt_id"),
		amountReceived: bigint("amount_received", { mode: "number" })
			.notNull()
			.default(0),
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
			columns: [table.paymentIntentId],
			foreignColumns: [paymentIntentSchema.id],
			name: "payment_intent_progress_payment_intent_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.latestAttemptId],
			foreignColumns: [paymentAttemptSchema.id],
			name: "payment_intent_progress_latest_attempt_fk",
		}).onDelete("restrict"),
		index("payment_intent_progress_latest_attempt_idx").on(
			table.latestAttemptId,
		),
		check(
			"payment_intent_progress_amount_received_check",
			sql.raw('"amount_received" >= 0'),
		),
	],
);
