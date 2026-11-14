import { column, defineTable, foreignKey, index, unique } from "@senly/schema";

export const pluginHookDeliverySchema = defineTable(
	"plugin_hook_deliveries",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		eventId: column.uuid("event_id").notNull(),
		pluginId: column.string("plugin_id", { length: 255 }).notNull(),
		hook: column.string("hook", { length: 64 }).notNull(),
		status: column
			.enum("status", ["pending", "completed", "failed"] as const, {
				enumName: "plugin_hook_delivery_status",
			})
			.default("pending")
			.notNull(),
		claimedAt: column.timestamptz("claimed_at"),
		completedAt: column.timestamptz("completed_at"),
		error: column.text("error"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		pluginHookDeliveriesEventPluginUnique: unique(
			"plugin_hook_deliveries_event_plugin_idx",
		).on(table.eventId, table.pluginId),
		pluginHookDeliveriesStatusIdx: index(
			"plugin_hook_deliveries_status_idx",
		).on(table.status, table.createdAt),
		pluginHookDeliveriesEventFk: foreignKey("plugin_hook_deliveries_event_fk")
			.columns(table.eventId)
			.references((schema) => schema.eventSchema!.id!)
			.onDelete("restrict"),
	}),
);
