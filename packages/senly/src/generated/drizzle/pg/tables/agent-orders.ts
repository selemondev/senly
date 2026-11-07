/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash agent_orders: sha256:1f2f26ad2866c49c */

import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	foreignKey,
	index,
	integer,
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
	agentOrderStatus,
	checkoutSession,
	currencyType,
	providerType,
} from "../enums";
import { agentAuthorizationPolicySchema } from "./agent-authorization-policies";
import { agentIdentitySchema } from "./agent-identities";
import { agentQuoteSchema } from "./agent-quotes";
import { checkoutSessionSchema } from "./checkout-sessions";
import { customerSchema } from "./customers";
import {
	invoiceSchema,
	paymentIntentSchema,
} from "./invoices__payment-intents";

export const agentOrderSchema: any = pgTable(
	"agent_orders",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		quoteId: uuid("quote_id").notNull(),
		agentIdentityId: uuid("agent_identity_id").notNull(),
		authorizationPolicyId: uuid("authorization_policy_id").notNull(),
		customerId: uuid("customer_id").notNull(),
		mode: checkoutSession("mode").notNull().default("PAYMENT"),
		currency: currencyType("currency").notNull().default("KES"),
		provider: providerType("provider").notNull().default("DARAJA"),
		status: agentOrderStatus("status").notNull().default("REQUIRES_APPROVAL"),
		totalAmount: integer("total_amount").notNull(),
		approvalRequired: boolean("approval_required").notNull().default(true),
		requiredApprovals: integer("required_approvals").notNull().default(1),
		approvalCount: integer("approval_count").notNull().default(0),
		approvalExpiresAt: timestamp("approval_expires_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}).notNull(),
		lineItems: jsonb("line_items").notNull(),
		approvedAt: timestamp("approved_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		approvedByType: varchar("approved_by_type", { length: 50 }),
		approvedById: varchar("approved_by_id", { length: 255 }),
		rejectedAt: timestamp("rejected_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		rejectedByType: varchar("rejected_by_type", { length: 50 }),
		rejectedById: varchar("rejected_by_id", { length: 255 }),
		rejectionReason: text("rejection_reason"),
		checkoutSessionId: uuid("checkout_session_id"),
		paymentIntentId: uuid("payment_intent_id"),
		invoiceId: uuid("invoice_id"),
		metadata: jsonb("metadata").notNull().default({}),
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
			columns: [table.quoteId],
			foreignColumns: [agentQuoteSchema.id],
			name: "agent_orders_quote_id_agent_quotes_id_fk_0",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.agentIdentityId],
			foreignColumns: [agentIdentitySchema.id],
			name: "agent_orders_agent_identity_id_agent_identities_id_fk_1",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.authorizationPolicyId],
			foreignColumns: [agentAuthorizationPolicySchema.id],
			name: "agent_orders_authorization_policy_id_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "agent_orders_customer_id_customers_id_fk_3",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.checkoutSessionId],
			foreignColumns: [checkoutSessionSchema.id],
			name: "agent_orders_checkout_session_id_checkout_sessions_id_fk_4",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.paymentIntentId],
			foreignColumns: [paymentIntentSchema.id],
			name: "agent_orders_payment_intent_id_payment_intents_id_fk_5",
		}).onDelete("set null"),
		foreignKey({
			columns: [table.invoiceId],
			foreignColumns: [invoiceSchema.id],
			name: "agent_orders_invoice_id_invoices_id_fk_6",
		}).onDelete("set null"),
		index("agent_orders_identity_idx").on(
			table.agentIdentityId,
			table.createdAt,
		),
		index("agent_orders_status_idx").on(table.status, table.createdAt),
		index("agent_orders_customer_idx").on(table.customerId),
		index("agent_orders_checkout_session_idx").on(table.checkoutSessionId),
		uniqueIndex("agent_orders_quote_idx").on(table.quoteId),
		check("agent_orders_payment_mode_check", sql.raw("\"mode\" = 'PAYMENT'")),
		check(
			"agent_orders_approval_required_check",
			sql.raw('"approval_required" = true'),
		),
		check(
			"agent_orders_attestor_type_check",
			sql.raw(
				'(("approved_by_type" IS NULL) OR ("approved_by_type" = \'human\')) AND (("rejected_by_type" IS NULL) OR ("rejected_by_type" = \'human\'))',
			),
		),
		check(
			"agent_orders_required_approvals_check",
			sql.raw('"required_approvals" > 0'),
		),
		check(
			"agent_orders_approval_count_check",
			sql.raw(
				'("approval_count" >= 0) AND ("approval_count" <= "required_approvals")',
			),
		),
		check(
			"agent_orders_rejected_at_check",
			sql.raw(
				'(("status" = \'REJECTED\') != true) OR (("rejected_at" IS NOT NULL))',
			),
		),
		check(
			"agent_orders_rejected_by_type_check",
			sql.raw(
				'(("status" = \'REJECTED\') != true) OR (("rejected_by_type" IS NOT NULL))',
			),
		),
		check(
			"agent_orders_rejected_by_id_check",
			sql.raw(
				'(("status" = \'REJECTED\') != true) OR (("rejected_by_id" IS NOT NULL))',
			),
		),
		check(
			"agent_orders_rejection_reason_check",
			sql.raw(
				'(("status" = \'REJECTED\') != true) OR (("rejection_reason" IS NOT NULL))',
			),
		),
		check("agent_orders_total_amount_check", sql.raw('"total_amount" > 0')),
	],
);
