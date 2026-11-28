/* Generated from Senly schema version 2026-11-26. DO NOT EDIT. */
/* eslint-disable */

import { sql } from "drizzle-orm";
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

import { providerRequestStatus, x402PaymentStatus } from "../enums";
import { agentAuthorizationPolicySchema } from "./agent-authorization-policies";
import { agentIdentitySchema } from "./agent-identities";
import { customerSchema } from "./customers";
import { paymentIntentSchema } from "./invoices__payment-intents";
import { paymentAttemptSchema } from "./payment-attempts";

export const x402PaymentSchema: any = pgTable(
	"x402_payments",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		paymentIntentId: uuid("payment_intent_id").notNull(),
		attemptId: uuid("attempt_id").notNull(),
		network: varchar("network", { length: 64 }).notNull(),
		assetId: varchar("asset_id", { length: 128 }).notNull(),
		payer: varchar("payer", { length: 128 }).notNull(),
		nonce: varchar("nonce", { length: 66 }).notNull(),
		resourceUrl: text("resource_url").notNull(),
		resourceUrlHash: varchar("resource_url_hash", { length: 64 }).notNull(),
		method: varchar("method", { length: 16 }).notNull(),
		paymentIdentifier: varchar("payment_identifier", { length: 128 }),
		requestFingerprint: varchar("request_fingerprint", {
			length: 64,
		}).notNull(),
		facilitatorTransaction: varchar("facilitator_transaction", {
			length: 128,
		}),
		status: x402PaymentStatus("status").notNull().default("VERIFIED"),
		sendStatus: providerRequestStatus("send_status")
			.notNull()
			.default("not_sent"),
		claimedUntil: timestamp("claimed_until", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		deliveredAt: timestamp("delivered_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		keptAt: timestamp("kept_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		customerId: uuid("customer_id"),
		agentIdentityId: uuid("agent_identity_id"),
		authorizationPolicyId: uuid("authorization_policy_id"),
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
		uniqueIndex("x402_payments_authorization_key").on(
			table.network,
			table.assetId,
			table.payer,
			table.nonce,
		),
		uniqueIndex("x402_payments_identifier_key")
			.on(table.resourceUrlHash, table.paymentIdentifier)
			.where(sql.raw('"payment_identifier" is not null')),
		uniqueIndex("x402_payments_attempt_key").on(table.attemptId),
		index("x402_payments_intent_idx").on(table.paymentIntentId),
		index("x402_payments_status_idx").on(table.status, table.createdAt),
		foreignKey({
			columns: [table.paymentIntentId],
			foreignColumns: [paymentIntentSchema.id],
			name: "x402_payments_intent_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.attemptId],
			foreignColumns: [paymentAttemptSchema.id],
			name: "x402_payments_attempt_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "x402_payments_customer_fk",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.agentIdentityId],
			foreignColumns: [agentIdentitySchema.id],
			name: "x402_payments_agent_identity_fk",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.authorizationPolicyId],
			foreignColumns: [agentAuthorizationPolicySchema.id],
			name: "x402_payments_authorization_policy_fk",
		}).onDelete("set null"),
	],
);
