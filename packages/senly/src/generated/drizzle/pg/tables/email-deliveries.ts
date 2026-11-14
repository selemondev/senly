/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

import {
	foreignKey,
	index,
	jsonb,
	pgTable,
	text,
	timestamp,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { emailDeliveryStatus } from "../enums";
import { customerSchema } from "./customers";
import { testClockSchema } from "./test-clocks";

export const emailDeliverySchema: any = pgTable(
	"email_deliveries",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		customerId: uuid("customer_id").notNull(),
		type: varchar("type", { length: 64 }).notNull(),
		recipient: varchar("recipient", { length: 320 }).notNull(),
		provider: varchar("provider", { length: 64 }),
		providerMessageId: varchar("provider_message_id", { length: 255 }),
		status: emailDeliveryStatus("status").notNull(),
		error: text("error"),
		testClockId: uuid("test_clock_id"),
		data: jsonb("data"),
		clockTime: timestamp("clock_time", {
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
	},
	(table) => [
		foreignKey({
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "email_deliveries_customer_fk",
		}).onDelete("restrict"),
		foreignKey({
			columns: [table.testClockId],
			foreignColumns: [testClockSchema.id],
			name: "email_deliveries_test_clock_fk",
		}).onDelete("restrict"),
		index("email_deliveries_customer_idx").on(
			table.customerId,
			table.createdAt,
		),
		index("email_deliveries_test_clock_idx").on(
			table.testClockId,
			table.createdAt,
		),
	],
);
