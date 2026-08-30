/**
 * Version snapshot: 2026-08-27
 * Table: session_events
 *
 * Source of truth for `sessionEventSchema` at the pre-production 2026-08-27 baseline.
 */
import { column, defineTable, foreignKey, index, unique } from "@senly/schema";

export const sessionEventSchema = defineTable(
	"session_events",
	{
		id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
		sessionId: column.uuid("session_id").notNull(),
		eventId: column.uuid("event_id").notNull(),
		createdAt: column.timestamptz("created_at").defaultNow().notNull(),
	},
	(table) => ({
		sessionEventSessionIdxIndex: index("session_event_session_idx").on(
			table.sessionId,
		),
		sessionEventEventIdxIndex: index("session_event_event_idx").on(
			table.eventId,
		),
		sessionEventSessionEventIdxUnique: unique(
			"session_event_session_event_idx",
		).on(table.sessionId, table.eventId),
		sessionEventsSessionIdCheckoutSessionsIdFk0ForeignKey: foreignKey(
			"session_events_session_id_checkout_sessions_id_fk_0",
		)
			.columns(table.sessionId)
			.references((schema) => schema.checkoutSessionSchema!.id!)
			.onDelete("cascade"),
		sessionEventsEventIdEventsIdFk1ForeignKey: foreignKey(
			"session_events_event_id_events_id_fk_1",
		)
			.columns(table.eventId)
			.references((schema) => schema.eventSchema!.id!)
			.onDelete("cascade"),
	}),
);
