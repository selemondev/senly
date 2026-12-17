/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash ledger_findings: sha256:3c8e5a1f7b2d9046 */

import {
	index,
	jsonb,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

export const ledgerFindingSchema: any = pgTable(
	"ledger_findings",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		findingKey: varchar("finding_key", { length: 128 }).notNull(),
		invariant: varchar("invariant", { length: 64 }).notNull(),
		severity: varchar("severity", { length: 16 }).notNull(),
		detail: text("detail").notNull(),
		evidence: jsonb("evidence").notNull(),
		detectedAt: timestamp("detected_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		})
			.notNull()
			.defaultNow(),
		lastSeenAt: timestamp("last_seen_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		})
			.notNull()
			.defaultNow(),
		resolvedAt: timestamp("resolved_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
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
		uniqueIndex("ledger_findings_finding_key_idx").on(table.findingKey),
		index("ledger_findings_resolved_at_idx").on(
			table.resolvedAt,
			table.detectedAt,
		),
	],
);
