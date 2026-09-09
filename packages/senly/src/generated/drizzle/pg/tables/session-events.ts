/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash session_events: sha256:3685145f2ccb2be4 */

import {
	foreignKey,
	index,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { checkoutSessionSchema } from "./checkout-sessions";
import { eventSchema } from "./events";

export const sessionEventSchema: any = pgTable(
	"session_events",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		sessionId: uuid("session_id").notNull(),
		eventId: uuid("event_id").notNull(),
		createdAt: timestamp("created_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		})
			.notNull()
			.defaultNow(),
	},
	(table) => [
		foreignKey({
			columns: [table.sessionId],
			foreignColumns: [checkoutSessionSchema.id],
			name: "session_events_session_id_checkout_sessions_id_fk_0",
		}).onDelete("cascade"),
		foreignKey({
			columns: [table.eventId],
			foreignColumns: [eventSchema.id],
			name: "session_events_event_id_events_id_fk_1",
		}).onDelete("cascade"),
		index("session_event_session_idx").on(table.sessionId),
		index("session_event_event_idx").on(table.eventId),
		uniqueIndex("session_event_session_event_idx").on(
			table.sessionId,
			table.eventId,
		),
	],
);
