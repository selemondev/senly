/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash revenue_recognition_slices: sha256:5d1b7c0e94a3f268 */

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

import { invoiceSchema } from "./invoices__payment-intents";

export const revenueRecognitionSliceSchema: any = pgTable(
	"revenue_recognition_slices",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		invoiceId: uuid("invoice_id").notNull(),
		subscriptionId: uuid("subscription_id"),
		recognizeAt: timestamp("recognize_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}).notNull(),
		amount: bigint("amount", { mode: "number" }).notNull(),
		recognizedAt: timestamp("recognized_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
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
			"revenue_recognition_slices_currency_check",
			sql.raw("\"currency\" ~ '^[A-Z]{3}$'"),
		),
		foreignKey({
			columns: [table.invoiceId],
			foreignColumns: [invoiceSchema.id],
			name: "revenue_recognition_slices_invoice_id_invoices_id_fk_0",
		}).onDelete("restrict"),
		index("revenue_recognition_slices_due_idx").on(
			table.recognizedAt,
			table.recognizeAt,
		),
		index("revenue_recognition_slices_invoice_idx").on(table.invoiceId),
		index("revenue_recognition_slices_subscription_idx").on(
			table.subscriptionId,
		),
		check("revenue_recognition_slices_amount_check", sql.raw('"amount" >= 0')),
	],
);
