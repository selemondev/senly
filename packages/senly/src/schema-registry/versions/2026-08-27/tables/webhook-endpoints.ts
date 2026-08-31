/**
 * Version snapshot: 2026-08-27
 * Table: webhook_endpoints
 *
 * Source of truth for `webHookEndpointSchema` at the pre-production 2026-08-27 baseline.
 */
import { check, column, defineTable, index, unique } from "@senly/schema";

export const webHookEndpointSchema = defineTable(
	"webhook_endpoints",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		// Bounded to fit the portable unique-key ceilings (2600-byte shared
		// B-tree entry / InnoDB 3072 bytes at utf8mb4): 600 chars * 4B + 2.
		url: column.string("url", { length: 600 }).notNull(),
		description: column.text("description"),
		enabledEvents: column.json("enabled_events").notNull(),
		isActive: column.boolean("is_active").default(true).notNull(),
		eventShape: column
			.enum("event_shape", ["snapshot", "thin"] as const, {
				enumName: "webhook_event_shape",
			})
			.default("snapshot")
			.notNull(),
		apiVersion: column.string("api_version", { length: 20 }).notNull(),
		metadata: column.json("metadata"),
		deleted: column.boolean("deleted").default(false).notNull(),
		deletedAt: column.timestamptz("deleted_at"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column.timestamptz("updated_at").notNull().runtimeOnUpdateNow(),
	},
	(table) => ({
		webhookEndpointActiveIdxIndex: index("webhook_endpoint_active_idx").on(
			table.isActive,
			table.deleted,
		),
		webhookEndpointUrlIdxUnique: unique("webhook_endpoint_url_idx")
			.on(table.url)
			.when(table.deleted.eq(false)),
		webhookEndpointUrlFormatCheck: check(
			"webhook_endpoint_url_format_check",
			table.url.like("https://%"),
		),
	}),
);
