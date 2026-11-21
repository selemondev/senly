/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	foreignKey,
	index,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { pgStringNumeric } from "@/core/db/runtime/decimal";

import { paymentAttemptSchema } from "./payment-attempts";
import { paymentReservationGroupSchema } from "./payment-reservation-groups";

export const paymentAttemptMatchKeySchema: any = pgTable(
	"payment_attempt_match_keys",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		attemptId: uuid("attempt_id").notNull(),
		provider: varchar("provider", { length: 64 }).notNull(),
		network: varchar("network", { length: 64 }).notNull(),
		matchKey: varchar("match_key", { length: 255 }).notNull(),
		groupId: uuid("group_id"),
		offset: pgStringNumeric("payment_attempt_match_keys", "offset", {
			precision: 38,
			scale: 0,
		}),
		active: boolean("active").notNull().default(true),
		reserved: boolean("reserved").notNull().default(true),
		releasedAt: timestamp("released_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		quarantineUntil: timestamp("quarantine_until", {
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
			columns: [table.attemptId],
			foreignColumns: [paymentAttemptSchema.id],
			name: "payment_attempt_match_keys_attempt_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.groupId],
			foreignColumns: [paymentReservationGroupSchema.id],
			name: "payment_attempt_match_keys_group_fk",
		}).onDelete("restrict"),
		index("payment_attempt_match_key_attempt_idx").on(table.attemptId),
		index("payment_attempt_match_key_group_idx").on(
			table.groupId,
			table.reserved,
		),
		uniqueIndex("payment_attempt_match_key_reserved_idx")
			.on(table.provider, table.network, table.matchKey)
			.where(sql.raw('"reserved" = true')),
		check(
			"payment_attempt_match_key_active_check",
			sql.raw('("active" = false) OR ("reserved" = true)'),
		),
		check(
			"payment_attempt_match_key_group_offset_check",
			sql.raw(
				'(("group_id" is null) AND ("offset" is null)) OR (("group_id" is not null) AND ("offset" is not null))',
			),
		),
	],
);
