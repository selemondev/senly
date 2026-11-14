import { column, defineTable, index, unique } from "@senly/schema";

export const ledgerFindingSchema = defineTable(
	"ledger_findings",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		findingKey: column.string("finding_key", { length: 128 }).notNull(),
		invariant: column.string("invariant", { length: 64 }).notNull(),
		severity: column.string("severity", { length: 16 }).notNull(),
		detail: column.text("detail").notNull(),
		evidence: column.json("evidence").notNull(),
		detectedAt: column.timestamptz("detected_at").defaultNow().notNull(),
		lastSeenAt: column.timestamptz("last_seen_at").defaultNow().notNull(),
		resolvedAt: column.timestamptz("resolved_at"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		ledgerFindingsFindingKeyIdxUnique: unique(
			"ledger_findings_finding_key_idx",
		).on(table.findingKey),
		ledgerFindingsResolvedAtIdxIndex: index(
			"ledger_findings_resolved_at_idx",
		).on(table.resolvedAt, table.detectedAt),
	}),
);
