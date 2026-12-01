/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

import { sql } from "drizzle-orm";
import {
	bigint,
	boolean,
	check,
	foreignKey,
	index,
	integer,
	jsonb,
	pgTable,
	timestamp,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { providerCallbackOutcome } from "../enums";
import { paymentIntentSchema } from "./invoices__payment-intents";
import { paymentReceiptSchema } from "./payment-receipts";
import { providerEventRecordSchema } from "./provider-event-records";
import { refundSchema } from "./refunds";

export const providerCallbackSchema: any = pgTable(
	"provider_callbacks",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		provider: varchar("provider", { length: 50 }).notNull(),
		route: varchar("route", { length: 255 }).notNull(),
		kind: varchar("kind", { length: 50 }).notNull().default("unknown"),
		sourceIp: varchar("source_ip", { length: 64 }),
		headers: jsonb("headers").notNull(),
		tokenPresent: boolean("token_present").notNull().default(false),
		body: jsonb("body"),
		bodyBytes: integer("body_bytes").notNull().default(0),
		bodySha256: varchar("body_sha256", { length: 64 }),
		bodyTruncated: boolean("body_truncated").notNull().default(false),
		httpStatus: integer("http_status"),
		responseBody: jsonb("response_body"),
		outcome: providerCallbackOutcome("outcome").notNull().default("received"),
		outcomeCode: varchar("outcome_code", { length: 100 }),
		providerCode: varchar("provider_code", { length: 20 }),
		providerReference: varchar("provider_reference", { length: 255 }),
		receiptNumber: varchar("receipt_number", { length: 64 }),
		amount: bigint("amount", { mode: "number" }),
		paymentIntentId: uuid("payment_intent_id"),
		refundId: uuid("refund_id"),
		paymentReceiptId: uuid("payment_receipt_id"),
		providerEventRecordId: uuid("provider_event_record_id"),
		durationMs: integer("duration_ms"),
		currency: varchar("currency", { length: 3 }).notNull(),
		createdAt: timestamp("created_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		})
			.notNull()
			.defaultNow(),
		processedAt: timestamp("processed_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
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
			"provider_callbacks_currency_check",
			sql.raw("\"currency\" ~ '^[A-Z]{3}$'"),
		),
		foreignKey({
			columns: [table.paymentIntentId],
			foreignColumns: [paymentIntentSchema.id],
			name: "provider_callbacks_payment_intent_id_payment_intents_id_fk_0",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.refundId],
			foreignColumns: [refundSchema.id],
			name: "provider_callbacks_refund_id_refunds_id_fk_1",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.paymentReceiptId],
			foreignColumns: [paymentReceiptSchema.id],
			name: "provider_callbacks_payment_receipt_id_payment_receipts_id_fk_2",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.providerEventRecordId],
			foreignColumns: [providerEventRecordSchema.id],
			name: "provider_callbacks_provider_event_record_id_fk_3",
		}).onDelete("set null"),
		index("provider_callbacks_created_at_idx").on(table.createdAt),
		index("provider_callbacks_outcome_idx").on(table.outcome, table.createdAt),
		index("provider_callbacks_provider_reference_idx").on(
			table.providerReference,
		),
		index("provider_callbacks_payment_intent_idx").on(table.paymentIntentId),
		index("provider_callbacks_receipt_number_idx").on(table.receiptNumber),
		index("provider_callbacks_payment_receipt_idx").on(table.paymentReceiptId),
		index("provider_callbacks_refund_idx").on(table.refundId),
		index("provider_callbacks_event_record_idx").on(
			table.providerEventRecordId,
		),
		check("provider_callbacks_body_bytes_check", sql.raw('"body_bytes" >= 0')),
	],
);
