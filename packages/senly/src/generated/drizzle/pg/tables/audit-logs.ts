/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash audit_logs: sha256:a92e4c725c7d1b01 */

import {
	index,
	jsonb,
	pgTable,
	text,
	timestamp,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { auditAction, auditActor } from "../enums";

export const auditLogSchema: any = pgTable(
	"audit_logs",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		action: auditAction("action").notNull(),
		actorType: auditActor("actor_type").notNull(),
		actorId: varchar("actor_id", { length: 255 }),
		objectType: varchar("object_type", { length: 50 }).notNull(),
		objectId: varchar("object_id", { length: 255 }).notNull(),
		changes: jsonb("changes"),
		ipAddress: varchar("ip_address", { length: 45 }),
		userAgent: text("user_agent"),
		apiVersion: varchar("api_version", { length: 20 }),
		metadata: jsonb("metadata"),
		createdAt: timestamp("created_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		})
			.notNull()
			.defaultNow(),
	},
	(table) => [
		index("audit_log_action_idx").on(table.action, table.createdAt),
		index("audit_log_actor_idx").on(table.actorType, table.actorId),
		index("audit_log_object_idx").on(
			table.objectType,
			table.objectId,
			table.createdAt,
		),
		index("audit_log_created_at_idx").on(table.createdAt),
	],
);
