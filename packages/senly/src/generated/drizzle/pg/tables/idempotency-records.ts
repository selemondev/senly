/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash idempotency_records: sha256:881854f406097595 */

import {
	index,
	integer,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

export const idempotencyRecordSchema: any = pgTable(
	"idempotency_records",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		scope: varchar("scope", { length: 100 }).notNull(),
		key: varchar("key", { length: 255 }).notNull(),
		requestHash: varchar("request_hash", { length: 128 }).notNull(),
		status: varchar("status", { length: 20 }).notNull(),
		responseBody: text("response_body"),
		responseStatus: integer("response_status"),
		errorBody: text("error_body"),
		lockedUntil: timestamp("locked_until", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		completedAt: timestamp("completed_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		failedAt: timestamp("failed_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		expiresAt: timestamp("expires_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}).notNull(),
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
		index("idempotency_records_status_idx").on(table.status),
		index("idempotency_records_expires_at_idx").on(table.expiresAt),
		uniqueIndex("idempotency_records_scope_key_idx").on(table.scope, table.key),
	],
);
