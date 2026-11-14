/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

import {
	foreignKey,
	index,
	pgTable,
	text,
	timestamp,
	uuid,
	varchar,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { emailDeliveryStatus } from "../enums";
import { customerSchema } from "./customers";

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
		index("email_deliveries_customer_idx").on(
			table.customerId,
			table.createdAt,
		),
	],
);
