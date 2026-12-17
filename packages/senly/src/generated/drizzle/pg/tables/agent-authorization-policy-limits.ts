/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

import { sql } from "drizzle-orm";
import {
	bigint,
	check,
	foreignKey,
	pgTable,
	timestamp,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";

import { agentAuthorizationPolicySchema } from "./agent-authorization-policies";

export const agentAuthorizationPolicyLimitSchema: any = pgTable(
	"agent_authorization_policy_limits",
	{
		policyId: uuid("policy_id").primaryKey().notNull(),
		currency: varchar("currency", { length: 3 }).primaryKey().notNull(),
		maxAmount: bigint("max_amount", { mode: "number" }).notNull(),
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
			columns: [table.policyId],
			foreignColumns: [agentAuthorizationPolicySchema.id],
			name: "agent_auth_policy_limits_policy_fk",
		}).onDelete("cascade"),
		check(
			"agent_auth_policy_limits_currency_check",
			sql.raw(`"currency" ~ '^[A-Z]{3}$'`),
		),
		check(
			"agent_auth_policy_limits_max_amount_check",
			sql.raw('"max_amount" > 0'),
		),
	],
);
