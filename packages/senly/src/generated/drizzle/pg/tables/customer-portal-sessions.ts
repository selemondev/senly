/* Generated from Senly schema version 2026-08-27. DO NOT EDIT. */
/* eslint-disable */

import {
	foreignKey,
	index,
	pgTable,
	timestamp,
	uuid,
} from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import { customerSchema } from "./customers";

export const customerPortalSessionSchema: any = pgTable(
	"customer_portal_sessions",
	{
		id: uuid("id")
			.primaryKey()
			.notNull()
			.$defaultFn(() => uuidv7()),
		customerId: uuid("customer_id").notNull(),
		expiresAt: timestamp("expires_at", {
			precision: 6,
			withTimezone: true,
			mode: "date",
		}).notNull(),
		revokedAt: timestamp("revoked_at", {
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
			columns: [table.customerId],
			foreignColumns: [customerSchema.id],
			name: "customer_portal_sessions_customer_id_customers_id_fk_0",
		}).onDelete("restrict"),
		index("customer_portal_sessions_customer_idx").on(
			table.customerId,
			table.createdAt,
		),
	],
);
