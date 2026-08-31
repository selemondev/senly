/**
 * Version snapshot: 2026-08-27
 * Table: agent_identities
 *
 * Source of truth for `agentIdentitySchema` at the pre-production 2026-08-27 baseline.
 */
import { column, defineTable, index, unique } from "@senly/schema";

export const agentIdentitySchema = defineTable(
	"agent_identities",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		name: column.string("name", { length: 255 }).notNull(),
		externalId: column.string("external_id", { length: 255 }),
		status: column
			.enum("status", ["ACTIVE", "REVOKED"] as const, {
				enumName: "agent_identity_status",
			})
			.default("ACTIVE")
			.notNull(),
		metadata: column.json("metadata").default({}).notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column.timestamptz("updated_at").notNull().runtimeOnUpdateNow(),
	},
	(table) => ({
		agentIdentitiesExternalIdIdxUnique: unique(
			"agent_identities_external_id_idx",
		)
			.on(table.externalId)
			.when(table.externalId.isNotNull()),
		agentIdentitiesStatusIdxIndex: index("agent_identities_status_idx").on(
			table.status,
			table.createdAt,
		),
	}),
);
