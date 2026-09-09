/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash agent_order_approvals: sha256:77ffb9e14ad0ade5 */

import { sql } from "drizzle-orm";
import {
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

import { agentOrderSchema } from "./agent-orders";

export const agentOrderApprovalSchema: any = pgTable(
	"agent_order_approvals",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		agentOrderId: uuid("agent_order_id").notNull(),
		approvedByType: varchar("approved_by_type", { length: 50 })
			.notNull()
			.default("human"),
		approvedById: varchar("approved_by_id", { length: 255 }).notNull(),
		metadata: jsonb("metadata").notNull().default({}),
		createdAt: timestamp("created_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		})
			.notNull()
			.defaultNow(),
	},
	(table) => [
		foreignKey({
			columns: [table.agentOrderId],
			foreignColumns: [agentOrderSchema.id],
			name: "agent_order_approvals_order_id_fk",
		}).onDelete("restrict"),
		index("agent_order_approvals_order_created_idx").on(
			table.agentOrderId,
			table.createdAt,
		),
		uniqueIndex("agent_order_approvals_order_approver_idx").on(
			table.agentOrderId,
			table.approvedById,
		),
		check(
			"agent_order_approvals_type_check",
			sql.raw("\"approved_by_type\" = 'human'"),
		),
	],
);
