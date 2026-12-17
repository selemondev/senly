/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash provider_event_records: sha256:4931307fa4c1ea9b */

import {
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

import { checkoutSessionSchema } from "./checkout-sessions";
import { paymentIntentSchema } from "./invoices__payment-intents";

export const providerEventRecordSchema: any = pgTable(
	"provider_event_records",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		provider: varchar("provider", { length: 50 }).notNull(),
		providerAccountId: varchar("provider_account_id", {
			length: 255,
		}).notNull(),
		eventId: varchar("event_id", { length: 255 }).notNull(),
		eventType: varchar("event_type", { length: 100 }).notNull(),
		paymentIntentId: uuid("payment_intent_id"),
		checkoutSessionId: uuid("checkout_session_id"),
		rawPayload: text("raw_payload").notNull(),
		providerReceiptNumber: varchar("provider_receipt_number", { length: 64 }),
		payloadHash: varchar("payload_hash", { length: 128 }).notNull(),
		status: varchar("status", { length: 20 }).notNull(),
		processedAt: timestamp("processed_at", {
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
		foreignKey({
			columns: [table.paymentIntentId],
			foreignColumns: [paymentIntentSchema.id],
			name: "provider_event_records_payment_intent_id_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.checkoutSessionId],
			foreignColumns: [checkoutSessionSchema.id],
			name: "provider_event_records_checkout_session_id_fk",
		}).onDelete("restrict"),
		index("provider_event_records_payment_intent_idx").on(
			table.paymentIntentId,
		),
		index("provider_event_records_status_idx").on(table.status),
		index("provider_event_records_stk_receipt_idx").on(
			table.eventType,
			table.providerReceiptNumber,
		),
		index("provider_event_records_checkout_session_idx").on(
			table.checkoutSessionId,
		),
		uniqueIndex("provider_event_records_provider_event_idx").on(
			table.provider,
			table.providerAccountId,
			table.eventId,
		),
	],
);
