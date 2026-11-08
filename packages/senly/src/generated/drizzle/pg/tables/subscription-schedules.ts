/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */
/* source-hash subscription_schedules: sha256:0f0ecd2019edbe2d */

import { sql } from "drizzle-orm";
import {
	check,
	foreignKey,
	index,
	integer,
	jsonb,
	pgTable,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { subscriptionScheduleStatus } from "../enums";
import { customerSchema } from "./customers";
import { subscriptionSchema } from "./subscriptions";

export const subscriptionScheduleSchema: any = pgTable(
	"subscription_schedules",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		subscriptionId: uuid("subscription_id").notNull(),
		customerId: uuid("customer_id").notNull(),
		status: subscriptionScheduleStatus("status").notNull().default("PENDING"),
		phases: jsonb("phases").notNull().default([]),
		appliedPhases: integer("applied_phases").notNull().default(0),
		nextPhaseAt: timestamp("next_phase_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		completedAt: timestamp("completed_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		canceledAt: timestamp("canceled_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		failedAt: timestamp("failed_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}),
		lastError: jsonb("last_error"),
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
			columns: [table.subscriptionId],
			foreignColumns: [subscriptionSchema.id],
			name: "subscription_schedules_subscription_id_subscriptions_id_fk_0",
		}).onDelete("cascade"),
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "subscription_schedules_customer_id_customers_id_fk_1",
		}).onDelete("restrict"),
		index("subscription_schedule_subscription_idx").on(table.subscriptionId),
		index("subscription_schedule_customer_idx").on(table.customerId),
		index("subscription_schedule_status_next_phase_idx").on(
			table.status,
			table.nextPhaseAt,
		),
		uniqueIndex("subscription_schedule_pending_idx")
			.on(table.subscriptionId)
			.where(sql.raw("\"status\" = 'PENDING'")),
		check(
			"subscription_schedule_applied_phases_non_negative",
			sql.raw('"applied_phases" >= 0'),
		),
	],
);
