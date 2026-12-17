/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash payouts: sha256:5b0c7d2e9a14f863 */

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

import { payoutStatus, providerRequestStatus } from "../enums";
import { customerSchema } from "./customers";
import { testClockSchema } from "./test-clocks";

export const payoutSchema: any = pgTable(
	"payouts",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		customerId: uuid("customer_id").notNull(),
		amount: bigint("amount", { mode: "number" }).notNull(),
		fromBalance: boolean("from_balance").notNull().default(false),
		currency: varchar("currency", { length: 3 }).notNull(),
		status: payoutStatus("status").notNull().default("PENDING"),
		provider: varchar("provider", { length: 50 }).notNull(),
		recipientIdentifier: varchar("recipient_identifier", {
			length: 20,
		}).notNull(),
		receiverPartyPublicName: varchar("receiver_party_public_name", {
			length: 255,
		}),
		originatorConversationId: varchar("originator_conversation_id", {
			length: 100,
		}).notNull(),
		conversationId: varchar("conversation_id", { length: 100 }),
		providerReference: varchar("provider_reference", { length: 255 }),
		sendStatus: providerRequestStatus("send_status")
			.notNull()
			.default("not_sent"),
		sentAt: timestamp("sent_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		fee: bigint("fee", { mode: "number" }),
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
		check("payouts_currency_check", sql.raw("\"currency\" ~ '^[A-Z]{3}$'")),
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "payouts_customer_id_customers_id_fk_0",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.testClockId],
			foreignColumns: [testClockSchema.id],
			name: "payouts_test_clock_id_test_clocks_id_fk_0",
		}).onDelete("restrict"),
		index("payouts_customer_idx").on(table.customerId, table.createdAt),
		index("payouts_status_idx").on(table.status, table.createdAt),
		uniqueIndex("payouts_idempotency_key_idx")
			.on(table.idempotencyKey)
			.where(sql.raw('"idempotency_key" IS NOT NULL')),
		uniqueIndex("payouts_originator_conversation_idx").on(
			table.originatorConversationId,
		),
		uniqueIndex("payouts_provider_reference_idx")
			.on(table.providerReference)
			.where(sql.raw('"provider_reference" IS NOT NULL')),
		check("payouts_amount_check", sql.raw('"amount" > 0')),
		check("payouts_fee_check", sql.raw('("fee" IS NULL) OR ("fee" >= 0)')),
		check(
			"payouts_succeeded_at_check",
			sql.raw(
				'(("status" = \'SUCCEEDED\') != true) OR (("succeeded_at" IS NOT NULL))',
			),
		),
		check(
			"payouts_failed_at_check",
			sql.raw(
				'(("status" = \'FAILED\') != true) OR (("failed_at" IS NOT NULL))',
			),
		),
		check(
			"payouts_canceled_at_check",
			sql.raw(
				'(("status" = \'CANCELED\') != true) OR (("canceled_at" IS NOT NULL))',
			),
		),
		index("payouts_test_clock_idx").on(table.testClockId),
	],
);
