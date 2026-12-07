/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash subscription_seats: sha256:d9530cce65a11aa3 */

import { sql } from "drizzle-orm";
import {
	check,
	foreignKey,
	index,
	jsonb,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { seatStatus } from "../enums";
import { customerSchema } from "./customers";
import { subscriptionItemSchema } from "./subscription-items";

export const subscriptionSeatSchema: any = pgTable(
	"subscription_seats",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		subscriptionItemId: uuid("subscription_item_id").notNull(),
		externalSeatId: varchar("external_seat_id", { length: 255 }).notNull(),
		customerId: uuid("customer_id"),
		status: seatStatus("status").notNull().default("ASSIGNED"),
		assignedAt: timestamp("assigned_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		})
			.notNull()
			.defaultNow(),
		revokedAt: timestamp("revoked_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		metadata: jsonb("metadata"),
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
			columns: [table.subscriptionItemId],
			foreignColumns: [subscriptionItemSchema.id],
			name: "subscription_seats_subscription_item_id_fk",
		}).onDelete("cascade"),
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "subscription_seats_customer_id_customers_id_fk_1",
		}).onDelete("restrict"),
		index("subscription_seats_item_status_idx").on(
			table.subscriptionItemId,
			table.status,
		),
		uniqueIndex("subscription_seats_assigned_idx")
			.on(table.subscriptionItemId, table.externalSeatId)
			.where(sql.raw("\"status\" = 'ASSIGNED'")),
		uniqueIndex("subscription_seats_assigned_customer_idx")
			.on(table.subscriptionItemId, table.customerId)
			.where(
				sql.raw('("status" = \'ASSIGNED\') AND ("customer_id" IS NOT NULL)'),
			),
		index("subscription_seats_customer_idx").on(table.customerId),
		check(
			"subscription_seats_revoked_at_check",
			sql.raw(
				'(("status" = \'REVOKED\') != true) OR (("revoked_at" IS NOT NULL))',
			),
		),
	],
);
