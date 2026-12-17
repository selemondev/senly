/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash webhook_deliveries: sha256:17ab443ac81ff051 */

import { sql } from "drizzle-orm";
import {
	check,
	foreignKey,
	index,
	integer,
	jsonb,
	pgTable,
	text,
	timestamp,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { webhookEventStatus, webhookTrigger } from "../enums";
import { eventSchema } from "./events";
import { webHookEndpointSchema } from "./webhook-endpoints";

export const webhookDeliverySchema: any = pgTable(
	"webhook_deliveries",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		endpointId: uuid("endpoint_id").notNull(),
		eventId: uuid("event_id").notNull(),
		url: varchar("url", { length: 2048 }).notNull(),
		payload: jsonb("payload").notNull(),
		headers: jsonb("headers"),
		statusCode: integer("status_code"),
		responseBody: text("response_body"),
		responseTimeMs: integer("response_time_ms"),
		error: text("error"),
		status: webhookEventStatus("status").notNull().default("PENDING"),
		attempts: integer("attempts").notNull().default(0),
		nextRetryAt: timestamp("next_retry_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		deliveredAt: timestamp("delivered_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		trigger: webhookTrigger("trigger").notNull().default("SYSTEM"),
		payloadRedactedAt: timestamp("payload_redacted_at", {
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
			columns: [table.endpointId],
			foreignColumns: [webHookEndpointSchema.id],
			name: "webhook_deliveries_endpoint_id_webhook_endpoints_id_fk_0",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.eventId],
			foreignColumns: [eventSchema.id],
			name: "webhook_deliveries_event_id_events_id_fk_1",
		}).onDelete("restrict"),
		index("webhook_deliveries_endpoint_idx").on(
			table.endpointId,
			table.createdAt,
		),
		index("webhook_deliveries_event_idx").on(table.eventId),
		index("webhook_deliveries_status_idx").on(table.status, table.createdAt),
		index("webhook_deliveries_retry_idx").on(table.status, table.nextRetryAt),
		index("webhook_deliveries_redaction_idx").on(
			table.payloadRedactedAt,
			table.createdAt,
		),
		check("webhook_deliveries_attempts_check", sql.raw('"attempts" >= 0')),
	],
);
