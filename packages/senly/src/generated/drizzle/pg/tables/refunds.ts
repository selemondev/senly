/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash refunds: sha256:6a2e3420d730ec4b */

import { sql } from "drizzle-orm";
import {
	bigint,
	boolean,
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
	providerRequestStatus,
	refundReason,
	refundStatus,
	refundTransferStatus,
} from "../enums";
import { customerSchema } from "./customers";
import { paymentIntentSchema } from "./invoices__payment-intents";
import { testClockSchema } from "./test-clocks";
import { transactionSchema } from "./transactions";

export const refundSchema: any = pgTable(
	"refunds",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		paymentIntentId: uuid("payment_intent_id").notNull(),
		transactionId: uuid("transaction_id"),
		customerId: uuid("customer_id").notNull(),
		amount: bigint("amount", { mode: "number" }).notNull(),
		fromBalance: boolean("from_balance").notNull().default(false),
		currency: varchar("currency", { length: 3 }).notNull(),
		reason: refundReason("reason").notNull().default("OTHER"),
		status: refundStatus("status").notNull().default("PENDING"),
		provider: varchar("provider", { length: 50 }).notNull(),
		reference: varchar("reference", { length: 100 }),
		providerReference: varchar("provider_reference", { length: 255 }),
		sendStatus: providerRequestStatus("send_status")
			.notNull()
			.default("not_sent"),
		sentAt: timestamp("sent_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		providerMetadata: jsonb("provider_metadata"),
		idempotencyKey: varchar("idempotency_key", { length: 255 }),
		lastError: jsonb("last_error"),
		description: text("description"),
		metadata: jsonb("metadata"),
		succeededAt: timestamp("succeeded_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		failedAt: timestamp("failed_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		canceledAt: timestamp("canceled_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		testClockId: uuid("test_clock_id"),
		network: varchar("network", { length: 64 }),
		providerReceipt: varchar("provider_receipt", { length: 255 }),
		destination: varchar("destination", { length: 255 }),
		destinationOverride: boolean("destination_override")
			.notNull()
			.default(false),
		sourceOverride: boolean("source_override").notNull().default(false),
		sentFrom: varchar("sent_from", { length: 255 }),
		reviewRequiredAt: timestamp("review_required_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		reviewReason: varchar("review_reason", { length: 64 }),
		transferStatus: refundTransferStatus("transfer_status"),
		transferNotFoundSince: timestamp("transfer_not_found_since", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		transferCheckedAt: timestamp("transfer_checked_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		screeningResult: varchar("screening_result", { length: 32 }),
		screenedAt: timestamp("screened_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		payerType: varchar("payer_type", { length: 32 }),
		payerIdentifier: varchar("payer_identifier", { length: 255 }),
		payerHash: varchar("payer_hash", { length: 64 }),
		payerRemovedAt: timestamp("payer_removed_at", {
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
		check("refunds_currency_check", sql.raw("\"currency\" ~ '^[A-Z]{3}$'")),
		foreignKey({
			columns: [table.paymentIntentId],
			foreignColumns: [paymentIntentSchema.id],
			name: "refunds_payment_intent_id_payment_intents_id_fk_0",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.transactionId],
			foreignColumns: [transactionSchema.id],
			name: "refunds_transaction_id_transactions_id_fk_1",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "refunds_customer_id_customers_id_fk_2",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.testClockId],
			foreignColumns: [testClockSchema.id],
			name: "refunds_test_clock_id_test_clocks_id_fk_0",
		}).onDelete("restrict"),
		index("refunds_payment_intent_idx").on(table.paymentIntentId),
		index("refunds_customer_idx").on(table.customerId, table.createdAt),
		index("refunds_status_idx").on(table.status, table.createdAt),
		uniqueIndex("refunds_idempotency_key_idx")
			.on(table.idempotencyKey)
			.where(sql.raw('"idempotency_key" IS NOT NULL')),
		uniqueIndex("refunds_reference_idx")
			.on(table.reference)
			.where(sql.raw('"reference" IS NOT NULL')),
		uniqueIndex("refunds_provider_reference_idx")
			.on(table.providerReference)
			.where(sql.raw('"provider_reference" IS NOT NULL')),
		uniqueIndex("refunds_external_reversal_reference_idx")
			.on(table.providerReference)
			.where(sql.raw("\"reason\" = 'EXTERNAL_REVERSAL'")),
		uniqueIndex("refunds_in_flight_idx")
			.on(table.paymentIntentId)
			.where(sql.raw("\"status\" IN ('PENDING', 'PROCESSING')")),
		uniqueIndex("refunds_provider_receipt_idx")
			.on(table.provider, table.network, table.providerReceipt)
			.where(sql.raw("\"status\" NOT IN ('FAILED', 'CANCELED')")),
		check("refunds_amount_check", sql.raw('"amount" > 0')),
		check(
			"refunds_succeeded_at_check",
			sql.raw(
				'(("status" = \'SUCCEEDED\') != true) OR (("succeeded_at" IS NOT NULL))',
			),
		),
		check(
			"refunds_failed_at_check",
			sql.raw(
				'(("status" = \'FAILED\') != true) OR (("failed_at" IS NOT NULL))',
			),
		),
		check(
			"refunds_canceled_at_check",
			sql.raw(
				'(("status" = \'CANCELED\') != true) OR (("canceled_at" IS NOT NULL))',
			),
		),
		index("refunds_test_clock_idx").on(table.testClockId),
		index("refund_payer_retention_idx").on(
			table.payerType,
			table.payerRemovedAt,
			table.updatedAt,
		),
	],
);
