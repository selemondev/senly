/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash agent_quotes: sha256:8b51255f15ee13c2 */

import { sql } from "drizzle-orm";
import {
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

import { agentQuoteStatus, checkoutSession, currencyType } from "../enums";
import { agentAuthorizationPolicySchema } from "./agent-authorization-policies";
import { agentIdentitySchema } from "./agent-identities";
import { customerSchema } from "./customers";

export const agentQuoteSchema: any = pgTable(
	"agent_quotes",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		agentIdentityId: uuid("agent_identity_id").notNull(),
		authorizationPolicyId: uuid("authorization_policy_id").notNull(),
		customerId: uuid("customer_id").notNull(),
		mode: checkoutSession("mode").notNull().default("PAYMENT"),
		currency: currencyType("currency").notNull().default("KES"),
		provider: varchar("provider", { length: 32 }).notNull().default("DARAJA"),
		status: agentQuoteStatus("status").notNull().default("OPEN"),
		totalAmount: integer("total_amount").notNull(),
		approvalRequired: boolean("approval_required").notNull().default(true),
		lineItems: jsonb("line_items").notNull(),
		expiresAt: timestamp("expires_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}).notNull(),
		acceptedAt: timestamp("accepted_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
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
			columns: [table.agentIdentityId],
			foreignColumns: [agentIdentitySchema.id],
			name: "agent_quotes_agent_identity_id_agent_identities_id_fk_0",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.authorizationPolicyId],
			foreignColumns: [agentAuthorizationPolicySchema.id],
			name: "agent_quotes_authorization_policy_id_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "agent_quotes_customer_id_customers_id_fk_2",
		}).onDelete("restrict"),
		index("agent_quotes_identity_idx").on(
			table.agentIdentityId,
			table.createdAt,
		),
		index("agent_quotes_status_idx").on(table.status, table.expiresAt),
		index("agent_quotes_customer_idx").on(table.customerId),
		check("agent_quotes_payment_mode_check", sql.raw("\"mode\" = 'PAYMENT'")),
		check(
			"agent_quotes_approval_required_check",
			sql.raw('"approval_required" = true'),
		),
		check("agent_quotes_total_amount_check", sql.raw('"total_amount" > 0')),
	],
);
