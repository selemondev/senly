/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash agent_identities: sha256:7f8a11cf1add03c7 */

import { sql } from "drizzle-orm";
import {
	index,
	jsonb,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { agentIdentityStatus } from "../enums";

export const agentIdentitySchema: any = pgTable(
	"agent_identities",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		name: varchar("name", { length: 255 }).notNull(),
		externalId: varchar("external_id", { length: 255 }),
		status: agentIdentityStatus("status").notNull().default("ACTIVE"),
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
		index("agent_identities_status_idx").on(table.status, table.createdAt),
		uniqueIndex("agent_identities_external_id_idx")
			.on(table.externalId)
			.where(sql.raw('"external_id" IS NOT NULL')),
	],
);
