import {
	column,
	defineTable,
	foreignKey,
	index,
	nonNegative,
} from "@senly/schema";

export const webhookDeliverySchema = defineTable(
	"webhook_deliveries",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		endpointId: column.uuid("endpoint_id").notNull(),
		eventId: column.uuid("event_id").notNull(),
		url: column.string("url", { length: 2048 }).notNull(),
		payload: column.json("payload").notNull(),
		headers: column.json("headers"),
		statusCode: column.integer("status_code"),
		responseBody: column.text("response_body"),
		responseTimeMs: column.integer("response_time_ms"),
		error: column.text("error"),
		status: column
			.enum(
				"status",
				["PENDING", "PROCESSING", "SUCCEEDED", "FAILED", "RETRYING"] as const,
				{ enumName: "webhook_event_status" },
			)
			.default("PENDING")
			.notNull(),
		attempts: column.integer("attempts").default(0).notNull(),
		nextRetryAt: column.timestamptz("next_retry_at"),
		deliveredAt: column.timestamptz("delivered_at"),
		trigger: column
			.enum("trigger", ["SYSTEM", "MANUAL", "RETRY"] as const, {
				enumName: "webhook_trigger",
			})
			.default("SYSTEM")
			.notNull(),
		payloadRedactedAt: column.timestamptz("payload_redacted_at"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		webhookDeliveriesEndpointIdxIndex: index(
			"webhook_deliveries_endpoint_idx",
		).on(table.endpointId, table.createdAt),
		webhookDeliveriesEventIdxIndex: index("webhook_deliveries_event_idx").on(
			table.eventId,
		),
		webhookDeliveriesStatusIdxIndex: index("webhook_deliveries_status_idx").on(
			table.status,
			table.createdAt,
		),
		webhookDeliveriesRetryIdxIndex: index("webhook_deliveries_retry_idx").on(
			table.status,
			table.nextRetryAt,
		),
		webhookDeliveriesRedactionIdxIndex: index(
			"webhook_deliveries_redaction_idx",
		).on(table.payloadRedactedAt, table.createdAt),
		webhookDeliveriesAttemptsCheck: nonNegative(
			"webhook_deliveries_attempts_check",
			table.attempts,
		),
		webhookDeliveriesEndpointIdWebhookEndpointsIdFk0ForeignKey: foreignKey(
			"webhook_deliveries_endpoint_id_webhook_endpoints_id_fk_0",
		)
			.columns(table.endpointId)
			.references((schema) => schema.webHookEndpointSchema!.id!)
			.onDelete("restrict"),
		webhookDeliveriesEventIdEventsIdFk1ForeignKey: foreignKey(
			"webhook_deliveries_event_id_events_id_fk_1",
		)
			.columns(table.eventId)
			.references((schema) => schema.eventSchema!.id!)
			.onDelete("restrict"),
	}),
);
