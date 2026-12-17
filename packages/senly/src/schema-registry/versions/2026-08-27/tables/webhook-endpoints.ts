import {
	check,
	column,
	defineTable,
	index,
	nonNegative,
	unique,
} from "@senly/schema";

export const webHookEndpointSchema = defineTable(
	"webhook_endpoints",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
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
		secretSealed: column.text("secret_sealed").notNull(),
		previousSecretSealed: column.text("previous_secret_sealed"),
		previousSecretExpiresAt: column.timestamptz("previous_secret_expires_at"),
		disabledReason: column.enum(
			"disabled_reason",
			["manual", "gone", "failing"] as const,
			{ enumName: "webhook_endpoint_disabled_reason" },
		),
		disabledAt: column.timestamptz("disabled_at"),
		failingSince: column.timestamptz("failing_since"),
		consecutiveFailures: column
			.integer("consecutive_failures")
			.default(0)
			.notNull(),
		throttledUntil: column.timestamptz("throttled_until"),
		metadata: column.json("metadata"),
		deleted: column.boolean("deleted").default(false).notNull(),
		deletedAt: column.timestamptz("deleted_at"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		webhookEndpointActiveIdxIndex: index("webhook_endpoint_active_idx").on(
			table.isActive,
			table.deleted,
		),
		webhookEndpointUrlIdxUnique: unique("webhook_endpoint_url_idx")
			.on(table.url)
			.when(table.deleted.eq(false)),
		webhookEndpointConsecutiveFailuresCheck: nonNegative(
			"webhook_endpoint_consecutive_failures_check",
			table.consecutiveFailures,
		),
		webhookEndpointUrlFormatCheck: check(
			"webhook_endpoint_url_format_check",
			table.url.like("https://%"),
		),
	}),
);
