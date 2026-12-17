/* Generated from Senly schema version 2026-11-26. DO NOT EDIT. */
/* eslint-disable */

import { sql } from "drizzle-orm";
import {
	bigint,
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

import { pgStringNumeric } from "@/core/db/runtime/decimal";

import { paymentAttemptFlow, paymentAttemptStatus } from "../enums";
import { paymentIntentSchema } from "./invoices__payment-intents";
import { paymentReceiptSchema } from "./payment-receipts";

export const paymentAttemptSchema: any = pgTable(
	"payment_attempts",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		paymentIntentId: uuid("payment_intent_id").notNull(),
		provider: varchar("provider", { length: 64 }).notNull(),
		network: varchar("network", { length: 64 }).notNull(),
		account: varchar("account", { length: 128 }).notNull(),
		flow: paymentAttemptFlow("flow").notNull(),
		status: paymentAttemptStatus("status").notNull().default("STARTED"),
		reference: varchar("reference", { length: 255 }),
		providerReference: varchar("provider_reference", { length: 255 }),
		linkReference: varchar("link_reference", { length: 255 }),
		payerType: varchar("payer_type", { length: 32 }),
		payerIdentifier: varchar("payer_identifier", { length: 255 }),
		payerHash: varchar("payer_hash", { length: 64 }),
		claimedPayer: varchar("claimed_payer", { length: 255 }),
		payerRemovedAt: timestamp("payer_removed_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		amount: bigint("amount", { mode: "number" }).notNull(),
		currency: varchar("currency", { length: 3 }).notNull(),
		assetId: varchar("asset_id", { length: 128 }).notNull(),
		assetSymbol: varchar("asset_symbol", { length: 32 }).notNull(),
		assetDecimals: integer("asset_decimals").notNull(),
		assetUnit: varchar("asset_unit", { length: 3 }).notNull(),
		assetAmount: pgStringNumeric("payment_attempts", "asset_amount", {
			precision: 38,
			scale: 0,
		}).notNull(),
		assetOffset: pgStringNumeric("payment_attempts", "asset_offset", {
			precision: 38,
			scale: 0,
		})
			.notNull()
			.default("0"),
		assetAmountReceived: pgStringNumeric(
			"payment_attempts",
			"asset_amount_received",
			{ precision: 38, scale: 0 },
		)
			.notNull()
			.default("0"),
		nextAction: jsonb("next_action"),
		lastError: jsonb("last_error"),
		raw: jsonb("raw"),
		receiptId: uuid("receipt_id"),
		hintReference: varchar("hint_reference", { length: 255 }),
		hintKey: varchar("hint_key", { length: 255 }),
		hintCheckedAt: timestamp("hint_checked_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		dunningAttempt: integer("dunning_attempt"),
		sentAt: timestamp("sent_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		checkedAt: timestamp("checked_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		reconciliationRequiredAt: timestamp("reconciliation_required_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		expiresAt: timestamp("expires_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		watchUntil: timestamp("watch_until", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		nextCheckAt: timestamp("next_check_at", {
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
			name: "payment_attempts_payment_intent_id_payment_intents_id_fk_0",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.receiptId],
			foreignColumns: [paymentReceiptSchema.id],
			name: "payment_attempts_receipt_id_payment_receipts_id_fk_1",
		}).onDelete("restrict"),
		index("payment_attempt_intent_idx").on(
			table.paymentIntentId,
			table.createdAt,
		),
		index("payment_attempt_provider_created_at_idx").on(
			table.provider,
			table.createdAt,
		),
		index("payment_attempt_payer_retention_idx").on(
			table.payerType,
			table.payerRemovedAt,
			table.updatedAt,
		),
		index("payment_attempt_payer_created_idx").on(
			table.payerIdentifier,
			table.payerType,
			table.createdAt,
		),
		index("payment_attempt_hint_key_idx").on(
			table.provider,
			table.network,
			table.hintKey,
		),
		uniqueIndex("payment_attempt_provider_reference_idx")
			.on(table.provider, table.providerReference)
			.where(sql.raw('"provider_reference" IS NOT NULL')),
		uniqueIndex("payment_attempt_live_idx")
			.on(table.paymentIntentId)
			.where(
				sql.raw("\"status\" IN ('STARTED', 'PENDING', 'OUTCOME_UNKNOWN')"),
			),
		uniqueIndex("payment_attempt_succeeded_idx")
			.on(table.paymentIntentId)
			.where(sql.raw("\"status\" = 'SUCCEEDED'")),
		check(
			"payment_attempt_asset_unit_check",
			sql.raw('"asset_unit" = "currency"'),
		),
		check(
			"payment_attempt_currency_format_check",
			sql.raw("\"currency\" ~ '^[A-Z]{3}$'"),
		),
		check(
			"payment_attempt_asset_unit_format_check",
			sql.raw("\"asset_unit\" ~ '^[A-Z]{3}$'"),
		),
		check(
			"payment_attempt_dunning_attempt_check",
			sql.raw('"dunning_attempt" > 0'),
		),
	],
);
