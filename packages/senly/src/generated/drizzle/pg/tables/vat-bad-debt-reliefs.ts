/* Generated from Senly schema version 2026-11-26. DO NOT EDIT. */
/* eslint-disable */

import { sql } from "drizzle-orm";
import {
	bigint,
	check,
	foreignKey,
	index,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { invoiceSchema } from "./invoices__payment-intents";

export const vatBadDebtReliefSchema: any = pgTable(
	"vat_bad_debt_reliefs",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		invoiceId: uuid("invoice_id").notNull(),
		currency: varchar("currency", { length: 3 }).notNull(),
		amount: bigint("amount", { mode: "number" }).notNull(),
		actor: varchar("actor", { length: 255 }).notNull(),
		note: text("note").notNull(),
		idempotencyKey: varchar("idempotency_key", { length: 255 }).notNull(),
		recordedAt: timestamp("recorded_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}).notNull(),
		createdAt: timestamp("created_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		})
			.notNull()
			.defaultNow(),
	},
	(table) => [
		foreignKey({
			columns: [table.invoiceId],
			foreignColumns: [invoiceSchema.id],
			name: "vat_bad_debt_reliefs_invoice_id_fk",
		}).onDelete("restrict"),
		uniqueIndex("vat_bad_debt_reliefs_idempotency_key_idx").on(
			table.idempotencyKey,
		),
		index("vat_bad_debt_reliefs_invoice_idx").on(table.invoiceId),
		check("vat_bad_debt_reliefs_amount_check", sql.raw('"amount" > 0')),
		check(
			"vat_bad_debt_reliefs_currency_check",
			sql.raw("\"currency\" ~ '^[A-Z]{3}$'"),
		),
	],
);
