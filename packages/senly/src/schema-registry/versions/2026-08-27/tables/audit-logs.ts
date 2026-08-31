/**
 * Version snapshot: 2026-08-27
 * Table: audit_logs
 *
 * Source of truth for `auditLogSchema` at the pre-production 2026-08-27 baseline.
 */
import { column, defineTable, immutable, index } from "@senly/schema";

export const auditLogSchema = defineTable(
	"audit_logs",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		action: column
			.enum("action", ["CREATE", "UPDATE", "DELETE", "CANCEL"] as const, {
				enumName: "audit_action",
			})
			.notNull(),
		actorType: column
			.enum("actor_type", ["PROVIDER", "SYSTEM", "API"] as const, {
				enumName: "audit_actor",
			})
			.notNull(),
		actorId: column.string("actor_id", { length: 255 }),
		objectType: column.string("object_type", { length: 50 }).notNull(),
		objectId: column.string("object_id", { length: 255 }).notNull(),
		changes: column.json("changes"),
		ipAddress: column.string("ip_address", { length: 45 }),
		userAgent: column.text("user_agent"),
		apiVersion: column.string("api_version", { length: 20 }),
		metadata: column.json("metadata"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		auditLogActionIdxIndex: index("audit_log_action_idx").on(
			table.action,
			table.createdAt,
		),
		auditLogActorIdxIndex: index("audit_log_actor_idx").on(
			table.actorType,
			table.actorId,
		),
		auditLogObjectIdxIndex: index("audit_log_object_idx").on(
			table.objectType,
			table.objectId,
			table.createdAt,
		),
		auditLogCreatedAtIdxIndex: index("audit_log_created_at_idx").on(
			table.createdAt,
		),
		auditLogsImmutable: immutable(),
	}),
);
