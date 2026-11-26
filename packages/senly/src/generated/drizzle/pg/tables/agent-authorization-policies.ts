/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash agent_authorization_policies: sha256:c404b37e08240380 */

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

import { agentIdentitySchema } from "./agent-identities";

export const agentAuthorizationPolicySchema: any = pgTable(
	"agent_authorization_policies",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		agentIdentityId: uuid("agent_identity_id").notNull(),
		name: varchar("name", { length: 255 }).notNull(),
		active: boolean("active").notNull().default(true),
		maxAmount: bigint("max_amount", { mode: "number" }).notNull(),
		allowedProviders: jsonb("allowed_providers").notNull(),
		requiredApprovals: integer("required_approvals").notNull().default(1),
		approvalWindowMinutes: integer("approval_window_minutes")
			.notNull()
			.default(1440),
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
			name: "agent_auth_policies_agent_identity_id_fk",
		}).onDelete("cascade"),
		index("agent_authorization_policies_identity_idx").on(
			table.agentIdentityId,
			table.createdAt,
		),
		index("agent_authorization_policies_active_idx").on(table.active),
		check(
			"agent_authorization_policies_max_amount_check",
			sql.raw('"max_amount" > 0'),
		),
		check(
			"agent_auth_policies_required_approvals_check",
			sql.raw('"required_approvals" > 0'),
		),
		check(
			"agent_auth_policies_approval_window_check",
			sql.raw('"approval_window_minutes" > 0'),
		),
	],
);
