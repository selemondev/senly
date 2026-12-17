import { column, defineTable, index, unique } from "@senly/schema";

import type { WhatsAppSendPayload } from "./types";

export const whatsappCustomerLinksSchema = defineTable(
	"whatsapp_customer_links",
	{
		id: column.string("id", { length: 48 }).primaryKey(),
		customerId: column.string("customer_id", { length: 64 }).notNull(),
		waId: column.string("wa_id", { length: 32 }).notNull(),
		phoneNumber: column.string("phone_number", { length: 32 }).notNull(),
		optedIn: column.boolean("opted_in").default(true).notNull(),
		lastInboundAt: column.timestamptz("last_inbound_at"),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		waIdUnique: unique("whatsapp_customer_links_wa_id_unique").on(table.waId),
		customerUnique: unique("whatsapp_customer_links_customer_unique").on(
			table.customerId,
		),
		phoneIdx: index("whatsapp_customer_links_phone_idx").on(table.phoneNumber),
	}),
);

export const whatsappDeliveriesSchema = defineTable(
	"whatsapp_deliveries",
	{
		id: column.string("id", { length: 48 }).primaryKey(),
		customerId: column.string("customer_id", { length: 64 }),
		toPhone: column.string("to_phone", { length: 32 }).notNull(),
		messageKind: column
			.enum("message_kind", ["template", "text", "interactive"] as const, {
				enumName: "whatsapp_message_kind",
			})
			.notNull(),
		templateName: column.string("template_name", { length: 128 }),
		payloadJson: column
			.json("payload_json")
			.$type<WhatsAppSendPayload>()
			.notNull(),
		providerMessageId: column.string("provider_message_id", { length: 128 }),
		status: column
			.enum(
				"status",
				["queued", "sent", "delivered", "read", "failed"] as const,
				{ enumName: "whatsapp_delivery_status" },
			)
			.default("queued")
			.notNull(),
		failureCode: column.string("failure_code", { length: 64 }),
		failureMessage: column.string("failure_message", { length: 500 }),
		idempotencyKey: column.string("idempotency_key", { length: 255 }).notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
		updatedAt: column
			.timestamptz("updated_at")
			.defaultNow()
			.notNull()
			.runtimeOnUpdateNow(),
	},
	(table) => ({
		idemUnique: unique("whatsapp_deliveries_idempotency_key_unique").on(
			table.idempotencyKey,
		),
		providerMsgUnique: unique(
			"whatsapp_deliveries_provider_message_id_unique",
		).on(table.providerMessageId),
		customerCreatedIdx: index("whatsapp_deliveries_customer_created_idx").on(
			table.customerId,
			table.createdAt,
		),
		statusCreatedIdx: index("whatsapp_deliveries_status_created_idx").on(
			table.status,
			table.createdAt,
		),
	}),
);

export const whatsappInboundEventsSchema = defineTable(
	"whatsapp_inbound_events",
	{
		id: column.string("id", { length: 48 }).primaryKey(),
		providerMessageId: column
			.string("provider_message_id", { length: 128 })
			.notNull(),
		waId: column.string("wa_id", { length: 32 }).notNull(),
		eventKind: column
			.enum(
				"event_kind",
				["text", "interactive", "button", "order", "other"] as const,
				{ enumName: "whatsapp_inbound_kind" },
			)
			.notNull(),
		receivedAt: column.timestamptz("received_at").defaultNow().notNull(),
	},
	(table) => ({
		providerMsgUnique: unique(
			"whatsapp_inbound_events_provider_message_id_unique",
		).on(table.providerMessageId),
	}),
);

export const whatsappTables = {
	whatsapp_customer_links: whatsappCustomerLinksSchema,
	whatsapp_deliveries: whatsappDeliveriesSchema,
	whatsapp_inbound_events: whatsappInboundEventsSchema,
};
