/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash license_key_activations: sha256:0089e93eee7203b0 */

import { sql } from "drizzle-orm";
import {
	boolean,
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

import { licenseKeySchema } from "./license-keys";

export const licenseKeyActivationSchema: any = pgTable(
	"license_key_activations",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		licenseKeyId: uuid("license_key_id").notNull(),
		label: varchar("label", { length: 255 }).notNull(),
		conditions: jsonb("conditions").notNull().default({}),
		meta: jsonb("meta").notNull().default({}),
		deleted: boolean("deleted").notNull().default(false),
		deletedAt: timestamp("deleted_at", {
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
		foreignKey({
			columns: [table.licenseKeyId],
			foreignColumns: [licenseKeySchema.id],
			name: "license_key_activations_license_key_id_license_keys_id_fk_0",
		}).onDelete("cascade"),
		index("license_key_activations_license_key_idx").on(table.licenseKeyId),
		uniqueIndex("license_key_activations_label_idx")
			.on(table.licenseKeyId, table.label)
			.where(sql.raw('"deleted" = false')),
	],
);
