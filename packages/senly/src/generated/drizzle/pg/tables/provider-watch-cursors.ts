/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

import {
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { pgStringNumeric } from "@/core/db/runtime/decimal";

import { providerWatchCursorStatus } from "../enums";

export const providerWatchCursorSchema: any = pgTable(
	"provider_watch_cursors",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		provider: varchar("provider", { length: 64 }).notNull(),
		network: varchar("network", { length: 64 }).notNull(),
		account: varchar("account", { length: 128 }).notNull(),
		stream: varchar("stream", { length: 64 }).notNull(),
		status: providerWatchCursorStatus("status").notNull().default("ACTIVE"),
		positionOrder: pgStringNumeric("provider_watch_cursors", "position_order", {
			precision: 38,
			scale: 0,
		}).notNull(),
		positionToken: text("position_token").notNull(),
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
		uniqueIndex("provider_watch_cursor_stream_idx").on(
			table.provider,
			table.network,
			table.account,
			table.stream,
		),
	],
);
