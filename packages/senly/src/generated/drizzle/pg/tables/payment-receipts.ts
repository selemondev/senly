/* Generated from Senly schema version 2026-11-26. DO NOT EDIT. */
/* eslint-disable */
/* source-hash payment_receipts: sha256:4a415604c55595fa */

import { sql } from "drizzle-orm";
import {
	bigint,
	boolean,
	check,
	foreignKey,
	index,
	jsonb,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { pgStringNumeric } from "@/core/db/runtime/decimal";

import { paymentReceiptStatus } from "../enums";
import {
	invoiceSchema,
	paymentIntentSchema,
} from "./invoices__payment-intents";
import { transactionSchema } from "./transactions";

export const paymentReceiptSchema: any = pgTable(
	"payment_receipts",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		provider: varchar("provider", { length: 50 }).notNull(),
		providerTransactionId: varchar("provider_transaction_id", {
			length: 255,
		}).notNull(),
		paymentReference: varchar("payment_reference", { length: 255 }).notNull(),
		amount: bigint("amount", { mode: "number" }).notNull(),
		currency: varchar("currency", { length: 3 }).notNull(),
		providerTransactionTime: varchar("provider_transaction_time", {
			length: 14,
		}).notNull(),
		providerRecordedAt: timestamp("provider_recorded_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}).notNull(),
		receiverAccountId: varchar("receiver_account_id", { length: 50 }).notNull(),
		receiverReference: varchar("receiver_reference", { length: 255 }),
		accountBalanceSnapshot: varchar("account_balance_snapshot", {
			length: 255,
		}),
		externalReference: varchar("external_reference", { length: 255 }),
		payerPhoneNumber: varchar("payer_phone_number", { length: 255 }).notNull(),
		normalizedPayerPhoneNumber: varchar("normalized_payer_phone_number", {
			length: 20,
		}),
		payerIsMasked: boolean("payer_is_masked").notNull().default(false),
		payerFirstName: varchar("payer_first_name", { length: 255 }),
		payerMiddleName: varchar("payer_middle_name", { length: 255 }),
		payerLastName: varchar("payer_last_name", { length: 255 }),
		matchedInvoiceId: uuid("matched_invoice_id"),
		paymentIntentId: uuid("payment_intent_id"),
		transactionRecordId: uuid("transaction_record_id"),
		rawPayload: jsonb("raw_payload").notNull(),
		simulated: boolean("simulated").notNull().default(false),
		status: paymentReceiptStatus("status").notNull(),
		statusChanges: jsonb("status_changes").notNull(),
		network: varchar("network", { length: 64 }).notNull(),
		assetId: varchar("asset_id", { length: 128 }).notNull(),
		assetAmount: pgStringNumeric("payment_receipts", "asset_amount", {
			precision: 38,
			scale: 0,
		}).notNull(),
		payerType: varchar("payer_type", { length: 32 }),
		payerIdentifier: varchar("payer_identifier", { length: 255 }),
		payerHash: varchar("payer_hash", { length: 64 }),
		payerRemovedAt: timestamp("payer_removed_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		account: varchar("account", { length: 128 }).notNull(),
		occurredAt: timestamp("occurred_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}).notNull(),
		settledAt: timestamp("settled_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		settledAmount: bigint("settled_amount", { mode: "number" }),
		settledCurrency: varchar("settled_currency", { length: 3 }),
		reviewReason: varchar("review_reason", { length: 64 }),
		raw: jsonb("raw"),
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
			"payment_receipts_currency_check",
			sql.raw("\"currency\" ~ '^[A-Z]{3}$'"),
		),
		foreignKey({
			columns: [table.matchedInvoiceId],
			foreignColumns: [invoiceSchema.id],
			name: "payment_receipts_matched_invoice_id_invoices_id_fk_0",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.paymentIntentId],
			foreignColumns: [paymentIntentSchema.id],
			name: "payment_receipts_payment_intent_id_payment_intents_id_fk_1",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.transactionRecordId],
			foreignColumns: [transactionSchema.id],
			name: "payment_receipts_transaction_record_id_transactions_id_fk_2",
		}).onDelete("set null"),
		index("payment_receipts_payment_reference_idx").on(table.paymentReference),
		index("payment_receipts_invoice_idx").on(table.matchedInvoiceId),
		index("payment_receipts_payment_intent_idx").on(table.paymentIntentId),
		index("payment_receipts_transaction_record_idx").on(
			table.transactionRecordId,
		),
		index("payment_receipts_payer_retention_idx").on(
			table.payerType,
			table.payerRemovedAt,
			table.settledAt,
		),
		index("payment_receipts_payer_retention_updated_idx").on(
			table.payerType,
			table.payerRemovedAt,
			table.updatedAt,
		),
		uniqueIndex("payment_receipts_provider_network_receipt_idx").on(
			table.provider,
			table.network,
			table.providerTransactionId,
		),
		check("payment_receipts_amount_check", sql.raw('"amount" > 0')),
		check(
			"payment_receipts_settled_amount_check",
			sql.raw('("settled_amount" IS NULL) OR ("settled_amount" > 0)'),
		),
		check(
			"payment_receipts_settled_currency_check",
			sql.raw(
				'("settled_currency" IS NULL) OR ("settled_currency" ~ \'^[A-Z]{3}$\')',
			),
		),
		check(
			"payment_receipts_settled_pair_check",
			sql.raw(
				'(("settled_amount" IS NULL) AND ("settled_currency" IS NULL)) OR (("settled_amount" IS NOT NULL) AND ("settled_currency" IS NOT NULL))',
			),
		),
	],
);
