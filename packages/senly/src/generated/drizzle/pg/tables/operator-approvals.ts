/* Generated from Senly schema version 2026-11-26. DO NOT EDIT. */
/* eslint-disable */

import { sql } from "drizzle-orm";
import {
	bigint,
	check,
	index,
	jsonb,
	pgTable,
	timestamp,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { operatorApprovalKind, operatorApprovalStatus } from "../enums";

export const operatorApprovalSchema: any = pgTable(
	"operator_approvals",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		action: varchar("action", { length: 64 }).notNull(),
		objectType: varchar("object_type", { length: 64 }).notNull(),
		objectId: varchar("object_id", { length: 128 }).notNull(),
		reasons: jsonb("reasons").notNull(),
		payload: jsonb("payload").notNull(),
		amount: bigint("amount", { mode: "number" }),
		currency: varchar("currency", { length: 3 }),
		status: operatorApprovalStatus("status").notNull().default("pending"),
		approvalKind: operatorApprovalKind("approval_kind"),
		requestedBy: varchar("requested_by", { length: 64 }).notNull(),
		requestedAt: timestamp("requested_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		})
			.notNull()
			.defaultNow(),
		selfApproveAfter: timestamp("self_approve_after", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}).notNull(),
		decidedBy: varchar("decided_by", { length: 64 }),
		decidedAt: timestamp("decided_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		result: jsonb("result"),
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
		index("operator_approvals_status_requested_at_idx").on(
			table.status,
			table.requestedAt,
		),
		index("operator_approvals_object_idx").on(
			table.objectType,
			table.objectId,
			table.status,
		),
		check(
			"operator_approvals_currency_check",
			sql`${table.currency} is null or ${table.currency} ~ '^[A-Z]{3}$'`,
		),
		check(
			"operator_approvals_approved_fields_check",
			sql`${table.status} <> 'approved' or (${table.approvalKind} is not null and ${table.decidedBy} is not null and ${table.decidedAt} is not null)`,
		),
	],
);
