/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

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
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import {
	creditNoteOutcome,
	creditNoteReason,
	creditNoteStatus,
} from "../enums";
import { customerSchema } from "./customers";
import { invoiceSchema } from "./invoices__payment-intents";
import { refundSchema } from "./refunds";

export const creditNoteSchema: any = pgTable(
	"credit_notes",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		number: varchar("number", { length: 32 }).notNull(),
		invoiceId: uuid("invoice_id").notNull(),
		customerId: uuid("customer_id").notNull(),
		status: creditNoteStatus("status").notNull().default("ISSUED"),
		outcome: creditNoteOutcome("outcome").notNull(),
		reason: creditNoteReason("reason").notNull().default("OTHER"),
		amount: bigint("amount", { mode: "number" }).notNull(),
		tax: bigint("tax", { mode: "number" }).notNull().default(0),
		currency: varchar("currency", { length: 3 }).notNull(),
		lines: jsonb("lines"),
		refundId: uuid("refund_id"),
		memo: text("memo"),
		metadata: jsonb("metadata"),
		voidedAt: timestamp("voided_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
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
			"credit_notes_currency_check",
			sql.raw("\"currency\" ~ '^[A-Z]{3}$'"),
		),
		foreignKey({
			columns: [table.invoiceId],
			foreignColumns: [invoiceSchema.id],
			name: "credit_notes_invoice_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "credit_notes_customer_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.refundId],
			foreignColumns: [refundSchema.id],
			name: "credit_notes_refund_fk",
		}).onDelete("restrict"),
		uniqueIndex("credit_notes_number_idx").on(table.number),
		index("credit_notes_invoice_idx").on(table.invoiceId, table.createdAt),
		index("credit_notes_customer_idx").on(table.customerId, table.createdAt),
		index("credit_notes_created_at_idx").on(table.createdAt),
		index("credit_notes_voided_at_idx").on(table.voidedAt),
		uniqueIndex("credit_notes_refund_idx")
			.on(table.refundId)
			.where(sql.raw('"refund_id" IS NOT NULL')),
		check("credit_notes_amount_check", sql.raw('"amount" > 0')),
		check("credit_notes_tax_non_negative_check", sql.raw('"tax" >= 0')),
	],
);
