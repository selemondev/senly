/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash benefit_files: sha256:e3e70dc0dc3bede8 */

import { sql } from "drizzle-orm";
import {
	bigint,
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

import { benefitSchema } from "./benefits";

export const benefitFileSchema: any = pgTable(
	"benefit_files",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		benefitId: uuid("benefit_id").notNull(),
		storageKey: varchar("storage_key", { length: 500 }).notNull(),
		filename: varchar("filename", { length: 512 }).notNull(),
		size: bigint("size", { mode: "number" }).notNull(),
		contentType: varchar("content_type", { length: 255 }),
		checksum: varchar("checksum", { length: 128 }),
		metadata: jsonb("metadata"),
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
			columns: [table.benefitId],
			foreignColumns: [benefitSchema.id],
			name: "benefit_files_benefit_id_benefits_id_fk_0",
		}).onDelete("cascade"),
		index("benefit_files_benefit_idx").on(table.benefitId),
		uniqueIndex("benefit_files_benefit_storage_key_idx").on(
			table.benefitId,
			table.storageKey,
		),
		check("benefit_files_size_check", sql.raw('"size" >= 0')),
	],
);
