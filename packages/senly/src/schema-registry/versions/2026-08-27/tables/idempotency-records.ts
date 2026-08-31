/**
 * Version snapshot: 2026-08-27
 * Table: idempotency_records
 *
 * Source of truth for `idempotencyRecordSchema` at the pre-production 2026-08-27 baseline.
 */
import { column, defineTable, index, unique } from "@senly/schema";

export const idempotencyRecordSchema = defineTable(
	"idempotency_records",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		scope: column.string("scope", { length: 100 }).notNull(),
		key: column.string("key", { length: 255 }).notNull(),
		requestHash: column.string("request_hash", { length: 128 }).notNull(),
		status: column.string("status", { length: 20 }).notNull(),
		responseBody: column.text("response_body"),
		responseStatus: column.integer("response_status"),
		errorBody: column.text("error_body"),
		lockedUntil: column.timestamptz("locked_until"),
		completedAt: column.timestamptz("completed_at"),
		failedAt: column.timestamptz("failed_at"),
		expiresAt: column.timestamptz("expires_at").notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column.timestamptz("updated_at").notNull().runtimeOnUpdateNow(),
	},
	(table) => ({
		idempotencyRecordsStatusIdxIndex: index(
			"idempotency_records_status_idx",
		).on(table.status),
		idempotencyRecordsExpiresAtIdxIndex: index(
			"idempotency_records_expires_at_idx",
		).on(table.expiresAt),
		idempotencyRecordsScopeKeyIdxUnique: unique(
			"idempotency_records_scope_key_idx",
		).on(table.scope, table.key),
	}),
);
